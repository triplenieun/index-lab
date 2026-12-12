package lab;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.autoconfigure.jdbc.DataSourceAutoConfiguration;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.context.annotation.Bean;
import java.util.function.LongSupplier;
import java.nio.channels.FileChannel;
import java.nio.channels.FileLock;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.io.IOException;

@EnableScheduling
@SpringBootApplication(exclude = DataSourceAutoConfiguration.class)
public class IndexLabApplication {
    @Bean
    LongSupplier availableStorageMiB(DatabaseCpu monitoring) {
        return monitoring::storageHeadroomMiB;
    }

    // Only the first process may recover interrupted jobs. The partial unique index
    // in SQLite serializes workers across both the server and commissioning commands.
    private static FileLock ownership;

    public static void main(String[] args) throws IOException {
        var path = System.getenv("LAB_DB_PATH");
        if (path != null && !path.isBlank()) {
            var file = Path.of(path).toAbsolutePath();
            java.nio.file.Files.createDirectories(file.getParent());
            var channel = FileChannel.open(Path.of(file + ".lock"), StandardOpenOption.CREATE, StandardOpenOption.WRITE);
            ownership = channel.tryLock();
            if (ownership == null && (args.length == 0 || !args[0].startsWith("--verify-lab=")))
                throw new IllegalStateException("Another Index Lab server owns this history.");
        }
        if (args.length == 0 || !args[0].startsWith("--verify-lab=")) {
            SpringApplication.run(IndexLabApplication.class, args);
            return;
        }
        // Preflight in a one-off container without any published HTTP endpoint.
        try (var context = SpringApplication.run(IndexLabApplication.class,
                "--server.address=127.0.0.1", "--server.port=0", "--logging.level.root=ERROR",
                "--lab.recover=false")) {
            LabVerification.check(context, args[0].substring("--verify-lab=".length()));
        }
    }
}
