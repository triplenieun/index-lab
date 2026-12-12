package lab;

import com.fasterxml.jackson.databind.ObjectMapper;
import lab.Models.Benchmark;
import lab.Models.Preview;
import lab.Models.Spec;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.sql.DriverManager;
import java.time.Instant;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

class GuestStoreTest {
    private static final String IP = "192.0.2.15";
    private static final Spec SPEC = new Spec("customer", 100_000, "uniform", "SELECT",
            "customer", "NONE", "common", 5, List.of(List.of("customer_id", "amount")));
    private static final Benchmark RESULT = new Benchmark(new Preview("SELECT 1", List.of(), ""), List.of(), List.of());
    @TempDir Path directory;
    private final ObjectMapper json = new ObjectMapper().findAndRegisterModules();

    private void finish(RunStore store, String id) {
        store.progress(id, 1, "starting");
        store.complete(id, RESULT, false);
    }

    @Test
    void reopeningKeepsLimitsAndWithdrawalRevokesBothCacheAndExistingGrants() throws Exception {
        var path = directory.resolve("runs.db").toString();
        var store = new RunStore(path, json);
        store.createGuest("guest", SPEC, IP);
        finish(store, "guest");
        var cpu = new RunStore.CpuPoint(Instant.EPOCH, 34);
        store.saveCpu("guest", List.of(cpu), false, "complete");

        var reopened = new RunStore(path, json);
        assertThat(reopened.remaining(IP)).isEqualTo(2);
        assertThat(reopened.cachedGuest(SPEC)).contains("guest");
        var grants = List.of("guest");
        assertThat(reopened.detail("guest", false, grants).orElseThrow().cpu()).isEmpty();
        assertThat(reopened.detail("guest", true).orElseThrow().cpu()).containsExactly(cpu);
        assertThat(reopened.publish("guest", true)).isTrue();
        assertThat(reopened.detail("guest", false).orElseThrow().cpu()).containsExactly(cpu);
        assertThat(reopened.publish("guest", false)).isTrue();
        assertThat(reopened.detail("guest", false, grants)).isEmpty();
        assertThat(reopened.list(false, grants)).isEmpty();
        assertThat(reopened.cachedGuest(SPEC)).isEmpty();
        assertThat(reopened.detail("guest", true)).isPresent();
    }

    @Test
    void cleanupRemovesOnlyExpiredEphemeralGuestRunsAndMeteringKeys() throws Exception {
        var path = directory.resolve("cleanup.db").toString();
        var store = new RunStore(path, json);
        store.create("admin", SPEC);
        finish(store, "admin");
        for (String id : List.of("ephemeral", "published", "withdrawn")) {
            store.createGuest(id, SPEC, IP);
            finish(store, id);
        }
        store.publish("published", true);
        store.publish("withdrawn", true);
        store.publish("withdrawn", false);
        try (var connection = DriverManager.getConnection("jdbc:sqlite:" + path);
             var statement = connection.createStatement()) {
            try (var rs = statement.executeQuery("SELECT guest_client FROM runs WHERE id='published'")) {
                assertThat(rs.next()).isTrue();
                assertThat(rs.getString(1)).matches("[a-f0-9]{64}");
            }
            statement.executeUpdate("UPDATE runs SET created_at=0,finished_at=1");
            assertThat(store.detail("ephemeral", false, List.of("ephemeral"))).isEmpty();
            store.expireGuestData();
            try (var rs = statement.executeQuery("SELECT count(guest_client) FROM runs")) {
                assertThat(rs.next()).isTrue();
                assertThat(rs.getInt(1)).isZero();
            }
        }
        assertThat(store.list(false)).extracting(RunStore.Summary::id).containsExactly("published");
        assertThat(store.list(true)).extracting(RunStore.Summary::id)
                .containsExactlyInAnyOrder("admin", "published", "withdrawn");
        assertThat(store.remaining(IP)).isEqualTo(3);
    }
}
