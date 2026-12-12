package lab;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import lab.Models.Benchmark;
import lab.Models.Spec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Repository;
import org.sqlite.SQLiteDataSource;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import java.util.Optional;

@Repository
class RunStore {
    enum Status { QUEUED, RUNNING, COMPLETED, FAILED, CANCELLED }
    record Summary(String id, Spec spec, Status status, int progress, String message,
                   boolean published, Instant createdAt, Instant finishedAt, boolean guest) {}
    record CpuPoint(Instant at, double value) {}
    record Detail(@JsonUnwrapped Summary summary, Benchmark result, List<CpuPoint> cpu, String cpuStatus) {}
    record Window(String id, Instant start, Instant end) {}

    private final ObjectMapper json;
    private final JdbcTemplate db;
    private final byte[] quotaSecret;

    @org.springframework.beans.factory.annotation.Autowired
    RunStore(@Value("${lab.db-path}") String dbPath, ObjectMapper json,
             @Value("${lab.recover:true}") boolean recover) throws IOException {
        this.json = json;
        Path file = Path.of(dbPath).toAbsolutePath();
        Files.createDirectories(file.getParent());
        var source = new SQLiteDataSource();
        source.setUrl("jdbc:sqlite:" + file + "?busy_timeout=5000");
        db = new JdbcTemplate(source);
        db.execute("PRAGMA journal_mode=WAL");
        db.execute("""
                CREATE TABLE IF NOT EXISTS runs (
                  id TEXT PRIMARY KEY, spec TEXT NOT NULL, status TEXT NOT NULL,
                  progress INTEGER NOT NULL DEFAULT 0, message TEXT NOT NULL,
                  published INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
                  finished_at INTEGER, result TEXT, cpu TEXT NOT NULL DEFAULT '[]',
                  cpu_status TEXT NOT NULL DEFAULT '실험 완료 후 수집', cpu_pending INTEGER NOT NULL DEFAULT 0
                )
                """);
        // Existing records have NULL guest_key and can never be guest cache hits.
        var columns = db.query("PRAGMA table_info(runs)", (rs, i) -> rs.getString("name"));
        if (!columns.contains("guest_key")) db.execute("ALTER TABLE runs ADD COLUMN guest_key TEXT");
        if (!columns.contains("guest_client")) db.execute("ALTER TABLE runs ADD COLUMN guest_client TEXT");
        db.execute("CREATE INDEX IF NOT EXISTS guest_reuse ON runs(guest_key,finished_at) WHERE guest_key IS NOT NULL");
        db.execute("CREATE INDEX IF NOT EXISTS guest_quota ON runs(guest_client,created_at) WHERE guest_client IS NOT NULL");
        db.execute("CREATE TABLE IF NOT EXISTS guest_salt (singleton INTEGER PRIMARY KEY CHECK(singleton=1), secret BLOB NOT NULL)");
        db.update("INSERT OR IGNORE INTO guest_salt VALUES (1, randomblob(32))");
        quotaSecret = db.queryForObject("SELECT secret FROM guest_salt WHERE singleton=1", byte[].class);
        // The single worker cannot resume a partially measured Oracle session after a restart.
        if (recover) db.update("""
                UPDATE runs SET status='FAILED', message='서버가 재시작되어 중단됐습니다. 다시 실행해 주세요.',
                    finished_at=?, cpu_status='측정 불가' WHERE status IN ('RUNNING', 'QUEUED')
                """, System.currentTimeMillis());
        db.execute("CREATE UNIQUE INDEX IF NOT EXISTS one_active_run ON runs ((1)) WHERE status IN ('QUEUED','RUNNING')");
        // Re-check early results saved before the final one-minute bucket arrived.
        if (recover) db.update("""
                UPDATE runs SET cpu_pending=1, cpu_status='OCI의 1분 평균 집계 대기 중'
                WHERE status='COMPLETED' AND cpu_pending=0 AND json_array_length(cpu)>0
                  AND unixepoch(json_extract(cpu, '$[#-1].at')) * 1000 < finished_at
                  AND finished_at > ?
                """, System.currentTimeMillis() - 3600_000L);
    }

    RunStore(String path, ObjectMapper json) throws IOException {
        this(path, json, true);
    }

    void create(String id, Spec spec) {
        int inserted = db.update("INSERT INTO runs (id,spec,status,message,created_at) VALUES (?,?, 'QUEUED','실험 대기 중',?) ON CONFLICT DO NOTHING",
                id, encode(spec), System.currentTimeMillis());
        if (inserted != 1) throw new org.springframework.web.server.ResponseStatusException(
                org.springframework.http.HttpStatus.CONFLICT, "이미 실행 중인 실험이 있습니다.");
    }

    private String guestKey(Spec spec) {
        // Preserve both design order and the order of each index's columns.
        return "guest-v1:" + encode(spec);
    }

    Optional<String> cachedGuest(Spec spec) {
        return db.query("""
                SELECT id FROM runs WHERE guest_key=? AND status='COMPLETED'
                    AND result IS NOT NULL AND finished_at>? ORDER BY finished_at DESC LIMIT 1
                """, (rs, i) -> rs.getString(1), guestKey(spec), System.currentTimeMillis() - GuestAccess.REUSE)
                .stream().findFirst();
    }

    int remaining(String address) {
        int used = db.queryForObject("SELECT COUNT(*) FROM runs WHERE guest_client=? AND created_at>?",
                Integer.class, GuestAccess.clientKey(address, quotaSecret), System.currentTimeMillis() - GuestAccess.WINDOW);
        return Math.max(0, GuestAccess.LIMIT - used);
    }

    void createGuest(String id, Spec spec, String address) {
        long now = System.currentTimeMillis();
        String client = GuestAccess.clientKey(address, quotaSecret);
        long cutoff = now - GuestAccess.WINDOW;
        // One atomic statement reserves the worker and accounts for this IP.
        int inserted = db.update("""
                INSERT INTO runs (id,spec,status,message,created_at,guest_key,guest_client)
                SELECT ?,?,'QUEUED','실험 대기 중',?,?,?
                WHERE (SELECT count(*) FROM runs WHERE guest_client=? AND created_at>?) < ?
                ON CONFLICT DO NOTHING
                """, id, encode(spec), now, guestKey(spec), client, client, cutoff, GuestAccess.LIMIT);
        if (inserted == 1) return;
        Long first = db.queryForObject("""
                SELECT CASE WHEN count(*)>=? THEN min(created_at) END FROM runs
                WHERE guest_client=? AND created_at>?
                """, Long.class, GuestAccess.LIMIT, client, cutoff);
        if (first != null) throw new GuestAccess.LimitReached(Math.max(1L, (first - cutoff + 999) / 1000));
        throw new org.springframework.web.server.ResponseStatusException(
                org.springframework.http.HttpStatus.CONFLICT, "이미 실행 중인 실험이 있습니다. 잠시 후 다시 시도해 주세요.");
    }

    @Scheduled(initialDelay = 60000, fixedDelay = 300000)
    void expireGuestData() {
        long now = System.currentTimeMillis();
        db.update("UPDATE runs SET guest_client=NULL WHERE guest_client IS NOT NULL AND created_at<=?",
                now - GuestAccess.WINDOW);
        // Keep administrator records, published results and explicitly withdrawn results.
        db.update("DELETE FROM runs WHERE guest_key<>'' AND published=0 AND finished_at<=?",
                now - GuestAccess.REUSE);
    }

    void progress(String id, int percent, String message) {
        db.update("""
                UPDATE runs SET status='RUNNING', progress=MAX(progress,?), message=?
                WHERE id=? AND status IN ('RUNNING','QUEUED')
                """, Math.clamp(percent, 0, 99), message, id);
    }

    void complete(String id, Benchmark benchmark, boolean monitoring) {
        db.update("""
                UPDATE runs SET status='COMPLETED',progress=100,message='실험 완료',finished_at=?,
                    result=?,cpu_pending=?,cpu_status=? WHERE id=? AND status='RUNNING'
                """, System.currentTimeMillis(), encode(benchmark), monitoring,
                monitoring ? "OCI의 1분 평균 집계 대기 중" : "측정 불가 · OCI Monitoring 미설정", id);
    }

    void fail(String id, Status status, String message) {
        db.update("""
                UPDATE runs SET status=?,message=?,finished_at=?,cpu_status='측정 불가'
                WHERE id=? AND status IN ('QUEUED','RUNNING')
                """, status.name(), message, System.currentTimeMillis(), id);
    }

    boolean publish(String id, boolean published) {
        // Withdrawing a guest result revokes both session access and automatic reuse.
        return db.update("""
                UPDATE runs SET published=?, guest_key=CASE WHEN ?=0 AND guest_key IS NOT NULL THEN '' ELSE guest_key END
                WHERE id=? AND status='COMPLETED'
                """, published, published, id) == 1;
    }

    List<Summary> list(boolean admin) {
        return list(admin, List.of());
    }

    private static final String VISIBLE = """
            (?=1 OR (published=1 AND status='COMPLETED')
             OR (guest_key<>'' AND (finished_at IS NULL OR finished_at>?)
                 AND id IN (SELECT value FROM json_each(?))))
            """;

    List<Summary> list(boolean admin, List<String> grants) {
        return db.query("""
                SELECT id,spec,status,progress,message,published,created_at,finished_at,guest_key
                FROM runs WHERE %s ORDER BY created_at DESC, rowid DESC
                """.formatted(VISIBLE), (rs, i) -> summary(rs, admin),
                admin, System.currentTimeMillis() - GuestAccess.REUSE, encode(grants));
    }

    Optional<Detail> detail(String id, boolean admin) {
        return detail(id, admin, List.of());
    }

    Optional<Detail> detail(String id, boolean admin, List<String> grants) {
        return db.query("SELECT * FROM runs WHERE id=? AND " + VISIBLE, (rs, i) -> {
            var summary = summary(rs, admin);
            boolean hideCpu = !admin && !summary.published();
            return new Detail(summary, decode(rs.getString("result"), new TypeReference<Benchmark>() {}),
                    hideCpu ? List.of() : decode(rs.getString("cpu"), new TypeReference<List<CpuPoint>>() {}),
                    hideCpu ? "DB 전체 사용률은 공개된 실험에서 확인할 수 있습니다." : rs.getString("cpu_status"));
        }, id, admin, System.currentTimeMillis() - GuestAccess.REUSE, encode(grants)).stream().findFirst();
    }

    List<Window> pending() {
        return db.query("""
                SELECT id,created_at,finished_at FROM runs WHERE cpu_pending=1 ORDER BY finished_at LIMIT 10
                """, (rs, i) -> new Window(rs.getString("id"), Instant.ofEpochMilli(rs.getLong("created_at")),
                Instant.ofEpochMilli(rs.getLong("finished_at"))));
    }

    void saveCpu(String id, List<CpuPoint> points, boolean pending, String status) {
        db.update("UPDATE runs SET cpu=?,cpu_pending=?,cpu_status=? WHERE id=?",
                encode(points), pending, status, id);
    }

    private Summary summary(ResultSet rs, boolean admin) throws SQLException {
        long end = rs.getLong("finished_at");
        Instant finishedAt = rs.wasNull() ? null : Instant.ofEpochMilli(end);
        Status status = Status.valueOf(rs.getString("status"));
        String message = !admin && status == Status.FAILED
                ? "실험을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요." : rs.getString("message");
        return new Summary(rs.getString("id"), decode(rs.getString("spec"), new TypeReference<Spec>() {}),
                status, rs.getInt("progress"), message, rs.getBoolean("published"),
                Instant.ofEpochMilli(rs.getLong("created_at")), finishedAt, rs.getString("guest_key") != null);
    }

    private String encode(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("실험 결과를 저장할 수 없습니다.", e);
        }
    }

    private <T> T decode(String value, TypeReference<T> type) {
        try {
            return value == null ? null : json.readValue(value, type);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("실험 결과를 읽을 수 없습니다.", e);
        }
    }
}
