package lab.oracle;

import lab.Models.Step;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Optional Oracle diagnostics. A missing privilege never turns into a zero-valued measurement. */
final class OracleStats {
    private static final String REDO_SQL = """
        SELECT m.value FROM v$mystat m JOIN v$statname s ON m.statistic#=s.statistic#
        WHERE s.name='redo size'""";
    private static final String CURSOR_SQL = """
        SELECT sql_id, child_number, RAWTOHEX(child_address), plan_hash_value, executions,
               elapsed_time, cpu_time, buffer_gets, disk_reads, physical_read_bytes
        FROM v$sql WHERE parsing_schema_name=USER AND sql_text LIKE ?""";
    private static final String PLAN_SQL = """
        SELECT id, parent_id, TRIM(operation||' '||options), object_name, cardinality,
               last_output_rows, cost
        FROM v$sql_plan_statistics_all
        WHERE sql_id=? AND child_number=? AND plan_hash_value=?
          AND (last_starts IS NULL OR last_starts > 0) ORDER BY id""";
    private static final String XPLAN_SQL = """
        SELECT plan_table_output FROM TABLE(DBMS_XPLAN.DISPLAY_CURSOR(?, ?, 'ALLSTATS LAST'))""";
    private static final String ESTIMATE_SQL = """
        SELECT id, parent_id, TRIM(operation||' '||options), object_name, cardinality,
               CAST(NULL AS NUMBER), cost
        FROM plan_table WHERE statement_id=? ORDER BY id""";
    private static final String INDEX_SQL = """
        SELECT i.blevel, i.leaf_blocks, i.clustering_factor, i.distinct_keys, s.bytes
        FROM user_indexes i LEFT JOIN user_segments s
          ON s.segment_name=i.index_name AND s.segment_type='INDEX'
        WHERE i.table_name='{orders}' AND i.index_name='{trial_index}'""";

    private final LabSession session;
    private final List<String> warnings;
    private final Map<String, Boolean> capabilities = new LinkedHashMap<>();

    OracleStats(LabSession session, List<String> warnings) {
        this.session = session;
        this.warnings = warnings;
    }

    Map<String, Boolean> probe() {
        var checks = Map.of(
            "sql", "SELECT sql_id, executions, elapsed_time, cpu_time, physical_read_bytes FROM v$sql WHERE 1=0",
            "plan", "SELECT last_output_rows, last_starts FROM v$sql_plan_statistics_all WHERE 1=0",
            "xplan", "SELECT 1 FROM v$session, v$sql_plan WHERE 1=0",
            "indexes", INDEX_SQL,
            "space", Orders.FREE_BYTES,
            "redo", REDO_SQL);
        checks.forEach((name, sql) -> {
            try {
                boolean row = session.query(sql, ResultSet::next);
                capabilities.put(name, !List.of("space", "redo").contains(name) || row);
            } catch (SQLException ignored) {
                session.check();
                capabilities.put(name, false);
            }
        });
        capabilities.put("xplan", capabilities.get("xplan") && capabilities.get("sql") && capabilities.get("plan"));
        return capabilities;
    }

    private interface Read<T> {
        T get() throws SQLException;
    }

    private <T> T optional(String name, String label, T missing, Read<T> read) {
        if (capabilities.getOrDefault(name, true)) {
            try {
                return read.get();
            } catch (SQLException e) {
                session.check();
                capabilities.put(name, false);
            }
        }
        warn(label + " 측정 불가. Oracle 통계 조회 권한 및 커서를 확인하세요.");
        return missing;
    }

    private void warn(String text) {
        if (!warnings.contains(text)) warnings.add(text);
    }

    Long redo() {
        return optional("redo", "리두 로그", null, () -> session.number(REDO_SQL));
    }

    void index(Map<String, Double> metrics) {
        optional("indexes", "인덱스 구조", false, () -> session.query(INDEX_SQL, rs -> {
            if (!rs.next()) return false;
            var keys = List.of("blevel", "leafBlocks", "clusteringFactor", "distinctKeys", "indexBytes");
            for (int i = 0; i < keys.size(); i++) {
                double value = rs.getDouble(i + 1);
                if (!rs.wasNull()) metrics.put(keys.get(i), value);
            }
            return true;
        }));
    }

    record Cursor(String sqlId, int child, String address, long planHash, long executions,
                  long elapsed, long cpu, long gets, long reads, long bytes) {}

    List<Cursor> cursors(String prefix) {
        return optional("sql", "SQL 커서 통계", List.of(), () -> session.query(CURSOR_SQL, rs -> {
            List<Cursor> cursors = new ArrayList<>();
            while (rs.next()) {
                cursors.add(new Cursor(rs.getString(1), rs.getInt(2), rs.getString(3), rs.getLong(4),
                    rs.getLong(5), rs.getLong(6), rs.getLong(7), rs.getLong(8), rs.getLong(9), rs.getLong(10)));
            }
            return cursors;
        }, prefix + "%"));
    }

    /** Require the same loaded child and exact execution count, otherwise its delta is ambiguous. */
    static boolean delta(Cursor start, Cursor end, int count, Map<String, Double> metrics) {
        if (!start.sqlId.equals(end.sqlId) || start.child != end.child || !start.address.equals(end.address)
            || start.planHash != end.planHash || end.executions - start.executions != count
            || end.elapsed < start.elapsed || end.cpu < start.cpu || end.gets < start.gets
            || end.reads < start.reads || end.bytes < start.bytes) return false;
        metrics.put("planHash", (double) end.planHash);
        metrics.put("dbMs", (end.elapsed-start.elapsed) / (1000d * count));
        metrics.put("cpuMs", (end.cpu-start.cpu) / (1000d * count));
        metrics.put("bufferGets", (end.gets-start.gets) / (double) count);
        metrics.put("diskReads", (end.reads-start.reads) / (double) count);
        metrics.put("readBytes", (end.bytes-start.bytes) / (double) count);
        return true;
    }

    record Plan(List<Step> steps, String text) {
        boolean estimated() {
            return text.startsWith("[EXPLAIN PLAN]");
        }
    }

    Plan plan(List<Cursor> before, List<Cursor> after, int count, Map<String, Double> metrics, String sql) throws SQLException {
        for (var end : after) {
            for (var start : before) {
                if (delta(start, end, count, metrics)) {
                    List<Step> steps = optional("plan", "실행 계획", List.of(),
                        () -> session.query(PLAN_SQL, OracleStats::readSteps, end.sqlId, end.child, end.planHash));
                    if (steps.isEmpty()) return estimate(sql);
                    if (steps.getFirst().cost() != null) metrics.put("cost", steps.getFirst().cost());
                    if (steps.stream().allMatch(step -> step.actualRows() == null)) {
                        warn("Oracle에서 행 단위 실행 통계를 제공하지 않아 실제 행 수는 측정 불가입니다.");
                    }
                    String text = optional("xplan", "DBMS_XPLAN", "",
                        () -> session.query(XPLAN_SQL, OracleStats::format, end.sqlId, end.child));
                    return new Plan(steps, text);
                }
            }
        }
        warn("동일한 커서의 반복 실행 횟수를 검증할 수 없어 해당 SQL의 커서 지표를 생략했습니다.");
        return estimate(sql);
    }

    /** EXPLAIN PLAN writes to PLAN_TABLE. Never persist these rows or infer runtime behavior from them. */
    private Plan estimate(String sql) throws SQLException {
        String id = UUID.randomUUID().toString().replace("-", "").substring(0, 28);
        try {
            session.execute("EXPLAIN PLAN SET STATEMENT_ID='" + id + "' FOR " + sql);
            var steps = session.query(ESTIMATE_SQL, OracleStats::readSteps, id);
            if (!steps.isEmpty()) {
                String text = optional("display", "DBMS_XPLAN.DISPLAY", "",
                    () -> session.query("SELECT plan_table_output FROM TABLE(DBMS_XPLAN.DISPLAY('PLAN_TABLE', ?, 'TYPICAL'))",
                        OracleStats::format, id));
                warn("실제 커서를 읽을 수 없는 구성에는 EXPLAIN PLAN 예상 계획을 표시합니다. 실제 접근 방식과 다를 수 있습니다.");
                return new Plan(steps, "[EXPLAIN PLAN] 예상 실행 계획 · 실제 행 수 측정 불가\n" + text);
            }
        } catch (SQLException ignored) {
            session.check();
        } finally {
            session.rollback();
        }
        warn("실제 실행 계획과 예상 계획을 모두 가져오지 못했습니다.");
        return new Plan(List.of(), "");
    }

    private static String format(ResultSet rs) throws SQLException {
        var output = new StringBuilder();
        while (rs.next()) output.append(rs.getString(1)).append('\n');
        return output.toString();
    }

    private static List<Step> readSteps(ResultSet rs) throws SQLException {
        List<Step> steps = new ArrayList<>();
        while (rs.next()) {
            var parent = rs.getBigDecimal(2);
            var estimated = rs.getBigDecimal(5);
            var actual = rs.getBigDecimal(6);
            var cost = rs.getBigDecimal(7);
            steps.add(new Step(rs.getInt(1), parent == null ? null : parent.intValue(), rs.getString(3),
                rs.getString(4), estimated == null ? null : estimated.longValue(),
                actual == null ? null : actual.longValue(), cost == null ? null : cost.doubleValue()));
        }
        return steps;
    }
}
