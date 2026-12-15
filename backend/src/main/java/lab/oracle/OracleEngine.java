package lab.oracle;

import lab.Models.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.time.LocalDateTime;
import java.util.*;
import java.util.concurrent.CancellationException;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.LongSupplier;

@Service
public class OracleEngine {
    private final String url;
    private final String user;
    private final String password;
    private final long freeMb;
    private final AtomicReference<LabSession> current = new AtomicReference<>();
    private LongSupplier storage = () -> 0L;

    @org.springframework.beans.factory.annotation.Autowired
    void setStorage(LongSupplier storage) {
        this.storage = storage;
    }

    public OracleEngine(@Value("${LAB_ORACLE_URL:}") String url,
                        @Value("${LAB_ORACLE_USER:INDEX_LAB}") String user,
                        @Value("${LAB_ORACLE_PASSWORD:}") String password,
                        @Value("${LAB_ORACLE_FREE_MB:0}") long freeMb) {
        this.url = url;
        this.user = user;
        this.password = password;
        this.freeMb = freeMb;
    }

    public Preview preview(Spec spec) {
        return ExperimentSql.preview(spec, LabTables.ADMIN);
    }

    public Preview previewGuest(Spec spec) {
        return ExperimentSql.preview(spec, LabTables.GUEST);
    }

    Connection open() throws SQLException {
        if (url.isBlank() || password.isBlank()) {
            throw new IllegalStateException("Oracle 연결 주소와 실습 계정 비밀번호를 설정하세요.");
        }
        if (!url.startsWith("jdbc:oracle:thin:@") || !"INDEX_LAB".equalsIgnoreCase(user)) {
            throw new IllegalStateException("Oracle Thin JDBC와 전용 INDEX_LAB 계정만 사용하세요.");
        }
        var properties = new Properties();
        properties.setProperty("user", user);
        properties.setProperty("password", password);
        properties.setProperty("oracle.net.CONNECT_TIMEOUT", "10000");
        properties.setProperty("oracle.jdbc.ReadTimeout", "660000");
        return DriverManager.getConnection(url, properties);
    }

    private void verify(LabSession session) throws SQLException {
        if (session.number("""
                SELECT COUNT(*) FROM dual WHERE SYS_CONTEXT('USERENV','SESSION_USER')='INDEX_LAB'
                AND SYS_CONTEXT('USERENV','CURRENT_SCHEMA')='INDEX_LAB'""") != 1) {
            throw new IllegalStateException("실습 전용 스키마를 확인할 수 없습니다.");
        }
    }

    public Probe probe() {
        try (var db = open()) {
            var session = new LabSession(db, null, LabTables.ADMIN);
            verify(session);
            var capabilities = new OracleStats(session, new ArrayList<>()).probe();
            return new Probe(true, capabilities, "Oracle 실습 계정 연결 완료");
        } catch (IllegalStateException e) {
            return new Probe(false, Map.of(), e.getMessage());
        } catch (SQLException e) {
            return new Probe(false, Map.of(), databaseError(e));
        }
    }

    private static String databaseError(SQLException e) {
        String message = switch (e.getErrorCode()) {
            case 1017, 28000, 28001 -> "Oracle 실습 계정 또는 비밀번호를 확인하세요.";
            case 1031, 942 -> "실습 계정의 권한 및 데이터 사전 접근을 확인하세요.";
            case 1536, 1652, 1653, 1654, 1950 -> "Oracle 저장 공간과 DATA 할당량을 확인하세요.";
            case 1013 -> "SQL 실행 제한 시간을 초과했습니다.";
            case 17002, 12514, 12541, 12154 -> "Oracle DB 상태와 서비스 주소 및 지갑 설정을 확인하세요.";
            default -> "Oracle 작업을 완료하지 못했습니다.";
        };
        return message + " (Oracle " + e.getErrorCode() + ")";
    }

    public void cancel() {
        LabSession job = current.get();
        if (job != null) job.cancel();
    }

    public Benchmark run(Spec spec, Progress progress) {
        return run(spec, progress, LabTables.ADMIN);
    }

    public Benchmark runGuest(Spec spec, Progress progress) {
        return run(spec, progress, LabTables.GUEST);
    }

    private Benchmark run(Spec spec, Progress progress, LabTables tables) {
        Preview preview = ExperimentSql.preview(spec, tables);
        try (var db = open()) {
            var session = new LabSession(db, progress, tables);
            if (!current.compareAndSet(null, session)) throw new IllegalStateException("다른 실험이 실행 중입니다.");
            try {
                db.setAutoCommit(false);
                verify(session);
                List<String> warnings = new ArrayList<>();
                var stats = new OracleStats(session, warnings);
                stats.probe();
                new Orders(session, freeMb, storage).prepare(spec, warnings);
                try {
                    return compare(spec, preview, session, stats, warnings);
                } finally {
                    // DDL commits implicitly. Roll back writes first, even after a cancel or timeout.
                    db.rollback();
                    Orders.dropTrialIndex(new LabSession(db, null, tables));
                }
            } finally {
                current.compareAndSet(session, null);
            }
        } catch (SQLException e) {
            if (progress.cancelled()) throw new CancellationException("실험을 취소했습니다.");
            throw new IllegalStateException(databaseError(e));
        }
    }

    private Benchmark compare(Spec spec, Preview preview, LabSession session, OracleStats stats,
                              List<String> warnings) throws SQLException {
        List<Variant> variants = new ArrayList<>();
        Result reference = null;
        int designs = 1 + spec.indexes().size();
        boolean top = spec.operation().equals("SELECT") && !spec.sort().equals("NONE");
        Long matches = top ? session.number("SELECT COUNT(*) FROM {orders} WHERE " + ExperimentSql.where(spec)) : null;
        for (int i = 0; i < designs; i++) {
            int start = 38 + 60 * i / designs;
            String label = i == 0 ? "기준" : "인덱스 " + i;
            session.report(start, label + " 준비 및 통계 수집");
            List<String> columns = i == 0 ? List.of() : spec.indexes().get(i-1);
            Map<String, Double> metrics = new LinkedHashMap<>();
            if (i == 0) {
                metrics.put("indexBytes", 0d);
                metrics.put("createMs", 0d);
            } else {
                Orders.dropTrialIndex(session);
                long build = System.nanoTime();
                session.execute(preview.ddl().get(i - 1));
                metrics.put("createMs", millis(build));
            }
            Orders.gatherStats(session);
            if (i > 0) stats.index(metrics);
            String marker = spec.operation() + " /*+ GATHER_PLAN_STATISTICS NO_RESULT_CACHE */ /*LAB"
                + UUID.randomUUID().toString().replace("-", "") + "*/";
            String sql = marker + preview.sql().substring(spec.operation().length());
            for (int warm = 0; warm < 2; warm++) {
                session.report(start, label + " 준비 실행 " + (warm + 1) + " / 2");
                Result result = execute(session, stats, spec, sql, top, false).result();
                if (reference == null) reference = result;
                checkResult(reference, result);
            }
            var before = stats.cursors(marker);
            List<Double> samples = new ArrayList<>();
            List<Long> redo = new ArrayList<>();
            for (int n = 0; n < spec.repetitions(); n++) {
                session.report(start + 60 * n / (designs * spec.repetitions()),
                    label + " 측정 " + (n + 1) + " / " + spec.repetitions());
                Measurement sample = execute(session, stats, spec, sql, top, true);
                checkResult(reference, sample.result());
                samples.add(sample.wallMs());
                if (sample.redo() != null) redo.add(sample.redo());
            }
            var plan = stats.plan(before, stats.cursors(marker), samples.size(), metrics, sql);
            if (redo.size() == samples.size()) metrics.put("redoBytes", redo.stream().mapToLong(Long::longValue).average().orElseThrow());
            if (spec.operation().equals("SELECT")) {
                long selected = top ? matches : reference.rows();
                metrics.put("selectivity", selected * 100d / spec.size());
            }
            metrics.put("rows", (double) reference.rows());
            elapsedMetrics(samples, metrics);
            var insights = explain(session.tables, columns, metrics, plan.estimated() ? List.of() : plan.steps(),
                i == 0 ? null : variants.getFirst());
            variants.add(new Variant(columns, metrics, samples, plan.steps(), plan.text(), insights));
        }
        session.report(98, "결과 검증 및 실험용 인덱스 정리");
        return new Benchmark(preview, variants, warnings);
    }

    private record Row(long customer, LocalDateTime date, long amount) {}
    private record Result(long rows, Long sum, Long maxProduct, List<Row> ordered) {}
    private record Measurement(Result result, double wallMs, Long redo) {}

    private static void checkResult(Result baseline, Result actual) {
        if (!baseline.equals(actual)) {
            throw new IllegalStateException("비교 대상의 처리 결과가 달라 실험을 중단했습니다.");
        }
    }

    private Measurement execute(LabSession session, OracleStats stats, Spec spec,
                                String sql, boolean top, boolean measured) throws SQLException {
        boolean query = spec.operation().equals("SELECT");
        Long before = !query && measured ? stats.redo() : null;
        try {
            Measurement sample = session.withStatement(sql, statement -> {
                statement.setFetchSize(128);
                long start = System.nanoTime();
                Result result = query ? select(statement, top, spec.projection() != null)
                                      : new Result(statement.executeUpdate(), null, null, List.of());
                return new Measurement(result, millis(start), null);
            });
            if (!query && sample.result().rows() != 1000) {
                throw new IllegalStateException("쓰기 건수가 1,000건과 일치하지 않습니다.");
            }
            Long after = before == null ? null : stats.redo();
            Long bytes = after != null && after >= before ? after - before : null;
            return new Measurement(sample.result(), sample.wallMs(), bytes);
        } finally {
            if (!query) session.rollback();
        }
    }

    private static Result select(PreparedStatement statement, boolean top, boolean product) throws SQLException {
        try (var rs = statement.executeQuery()) {
            if (top) {
                var rows = new ArrayList<Row>();
                while (rs.next()) rows.add(new Row(rs.getLong(1), rs.getTimestamp(2).toLocalDateTime(), rs.getLong(3)));
                return new Result(rows.size(), null, null, rows);
            }
            if (!rs.next()) throw new IllegalStateException("집계 결과가 없습니다.");
            long count = rs.getLong(1);
            long sum = rs.getLong(2);
            Long amount = rs.wasNull() ? null : sum;
            Long maxProduct = null;
            if (product) {
                long id = rs.getLong(3);
                if (!rs.wasNull()) maxProduct = id;
            }
            if (rs.next()) throw new IllegalStateException("예상하지 못한 집계 결과입니다.");
            return new Result(count, amount, maxProduct, List.of());
        }
    }

    private static double millis(long start) {
        return (System.nanoTime() - start) / 1_000_000d;
    }

    static void elapsedMetrics(List<Double> samples, Map<String, Double> metrics) {
        double[] sorted = samples.stream().mapToDouble(Double::doubleValue).sorted().toArray();
        int size = sorted.length;
        metrics.put("wallMs", Arrays.stream(sorted).average().orElseThrow());
        metrics.put("medianMs", (sorted[(size - 1)/2] + sorted[size/2]) / 2);
        metrics.put("p95Ms", sorted[(int) Math.ceil(0.95 * size) - 1]);
    }

    static List<String> explain(LabTables tables, List<String> columns, Map<String, Double> metrics, List<Step> plan, Variant baseline) {
        var notes = new ArrayList<String>();
        boolean index = plan.stream().anyMatch(s -> tables.index.equals(s.objectName()));
        boolean tableScan = plan.stream().anyMatch(s -> s.operation().startsWith("TABLE ACCESS") && s.operation().contains("FULL"));
        if (!columns.isEmpty() && index) {
            notes.add("실행 계획에 보조 인덱스 탐색이 포함됐습니다.");
            if (metrics.containsKey("selectivity") && plan.stream().noneMatch(s -> s.operation().startsWith("TABLE ACCESS"))) {
                notes.add("테이블 접근 단계가 보이지 않습니다. 인덱스만으로 필요한 값을 읽을 수 있는 구성입니다.");
            } else if (plan.stream().anyMatch(s -> s.operation().contains("BY INDEX ROWID"))) {
                notes.add("인덱스가 찾은 ROWID로 테이블을 다시 읽었습니다. 일치하는 행이 많거나 흩어져 있으면 읽기 비용이 커질 수 있어요.");
            }
        } else if (tableScan) {
            notes.add(columns.isEmpty() ? "기준 계획은 주문 테이블을 전체 스캔했습니다." :
                "보조 인덱스가 있지만 전체 스캔이 선택됐습니다. 조건에 맞는 행 비율과 인덱스 선두 컬럼을 확인하세요.");
        } else if (!columns.isEmpty() && !plan.isEmpty()) {
            notes.add("보조 인덱스를 탐색하는 연산이 관측되지 않았습니다.");
        }
        if (baseline != null) {
            for (String key : List.of("wallMs", "bufferGets")) {
                Double base = baseline.metrics().get(key);
                Double now = metrics.get(key);
                if (base == null || now == null || base <= 0) continue;
                double rate = (now / base - 1) * 100;
                String label = key.equals("wallMs") ? "평균 실행 시간" : "논리적 읽기";
                notes.add(Math.abs(rate) < 0.05 ? label + " 변화가 0.05% 미만입니다." :
                    String.format(Locale.ROOT, "%s 기준 대비 %.1f%% %s", label, Math.abs(rate), rate < 0 ? "감소" : "증가"));
            }
            if (!baseline.planText().startsWith("[EXPLAIN PLAN]") && baseline.plan().stream().anyMatch(OracleEngine::sortOperation)
                && !plan.isEmpty() && plan.stream().noneMatch(OracleEngine::sortOperation)) {
                notes.add("기준 계획에 있던 정렬 연산이 사라졌습니다. 인덱스 순서대로 결과를 읽는지 확인하세요.");
            }
        }
        if (!metrics.containsKey("selectivity")) notes.add("쓰기 시간은 1,000건 변경 기준이며 롤백 시간은 제외했습니다.");
        if (plan.isEmpty()) notes.add("실제 실행 계획을 확인할 수 없어 접근 방식은 판단하지 않았습니다.");
        return notes;
    }

    private static boolean sortOperation(Step step) {
        return step.operation().contains("SORT ORDER BY") || step.operation().contains("WINDOW SORT");
    }
}
