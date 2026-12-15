package lab.oracle;

import lab.Models.*;
import org.junit.jupiter.api.Test;

import java.sql.SQLException;
import java.util.*;
import java.util.concurrent.CancellationException;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class OracleEngineTest {
    private final OracleEngine engine = new OracleEngine("", "INDEX_LAB", "", 0);

    @Test
    void onlyFixedNonCoveringAggregateIsAllowedAndExistingSpecsRoundTrip() throws Exception {
        var indexes = List.of(List.of("amount"));
        var original = spec("SELECT", "amount", "NONE", indexes);
        var json = new com.fasterxml.jackson.databind.ObjectMapper();
        String old = json.writeValueAsString(original);
        assertThat(old).doesNotContain("projection");
        assertThat(json.readValue(old, Spec.class)).isEqualTo(original);
        assertThat(engine.preview(original).sql()).doesNotContain("MAX(product_id)");
        for (var mode : List.of("product", "unknown")) {
            var projection = new Spec("selectivity", 100000, "uniform", "SELECT", "amount",
                "NONE", "rare", 5, indexes, mode);
            if (mode.equals("product")) {
                assertThat(engine.preview(projection).sql()).contains("MAX(product_id)", "amount >= 99900");
                assertThat(json.readValue(json.writeValueAsString(projection), Spec.class)).isEqualTo(projection);
            } else assertThatThrownBy(() -> engine.preview(projection)).isInstanceOf(IllegalArgumentException.class);
        }
        assertThatThrownBy(() -> engine.preview(new Spec("sort", 100000, "uniform", "SELECT",
            "amount", "DESC", "rare", 5, indexes, "product"))).isInstanceOf(IllegalArgumentException.class);
    }

    private Spec spec(String operation, String predicate, String sort, List<List<String>> indexes) {
        return new Spec("customer", 100_000, "uniform", operation, predicate, sort, "common", 10, indexes);
    }

    @Test
    void constructsOnlyAllowedColumnOrdersAndBoundedQueries() {
        var indexes = List.of(List.of("customer_id","order_date"), List.of("order_date","customer_id"));
        Preview p = engine.preview(spec("SELECT", "customer_date", "DESC", indexes));
        assertThat(p.ddl()).containsExactly(
            "CREATE INDEX LAB_TRIAL_IDX ON LAB_ORDERS (customer_id, order_date)",
            "CREATE INDEX LAB_TRIAL_IDX ON LAB_ORDERS (order_date, customer_id)");
        assertThat(p.sql()).contains("customer_id = 42", "DATE '2025-04-01'", "DESC FETCH FIRST 100 ROWS ONLY");
        assertThat(engine.preview(spec("SELECT", "date_function", "NONE", indexes)).sql())
            .contains("TRUNC(order_date)", "2025-06-15");
        assertThat(engine.preview(spec("SELECT", "date", "NONE", indexes)).sql())
            .contains(">= DATE '2025-06-15'", "< DATE '2025-06-16'");
        assertThat(engine.preview(spec("UPDATE", "status", "NONE", indexes)).sql())
            .contains("WHERE order_id BETWEEN 1 AND 1000");
        assertThat(engine.preview(spec("INSERT", "status", "NONE", indexes)).sql())
            .contains("order_id + 100000", "WHERE order_id BETWEEN 1 AND 1000");
    }

    @Test
    void rejectsUnsafeOrImpossibleSpecsBeforeConnecting() {
        assertThatThrownBy(() -> engine.preview(null)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> engine.preview(spec("SELECT", "amount", "ASC; DROP TABLE X", List.of())))
            .isInstanceOf(IllegalArgumentException.class);
        for (var invalid : List.of(List.of("order_id"), List.of("region", "region"),
                                    List.of("amount) DROP TABLE x --"), List.of("description"))) {
            assertThatThrownBy(() -> engine.preview(spec("SELECT", "date", "NONE", List.of(invalid))))
                .isInstanceOf(IllegalArgumentException.class);
        }
        assertThatThrownBy(() -> engine.preview(spec("SELECT", "date", "NONE", List.of(List.of("status"), List.of("status")))))
            .isInstanceOf(IllegalArgumentException.class);
        assertThat(new OracleEngine("jdbc:oracle:thin:@x", "ADMIN", "x", 0).probe().connected()).isFalse();
        assertThat(engine.probe().connected()).isFalse();
    }

    @Test
    void averagesCursorDeltasAndRejectsResetOrDifferentCursor() {
        var base = new OracleStats.Cursor("x", 0, "a", 111, 2, 2000, 1000, 100, 4, 8000);
        var last = new OracleStats.Cursor("x", 0, "a", 111, 7, 22000, 6000, 200, 14, 18000);
        Map<String, Double> metrics = new HashMap<>();
        assertThat(OracleStats.delta(base, last, 10, metrics)).isFalse();
        assertThat(OracleStats.delta(last, base, 5, metrics)).isFalse();
        var reloaded = new OracleStats.Cursor("x", 0, "b", 111, 7, 22000, 6000, 200, 14, 18000);
        assertThat(OracleStats.delta(base, reloaded, 5, metrics)).isFalse();
        assertThat(metrics).isEmpty();
        assertThat(OracleStats.delta(base, last, 5, metrics)).isTrue();
        assertThat(metrics).containsEntry("dbMs", 4d).containsEntry("cpuMs", 1d)
            .containsEntry("bufferGets", 20d).containsEntry("diskReads", 2d).containsEntry("readBytes", 2000d);
    }

    @Test
    void usesNearestRankP95AndMedianWithoutReorderingSamples() {
        Map<String, Double> metrics = new HashMap<>();
        var samples = List.of(10d,1d,3d,7d,2d,4d,5d,6d,8d,9d);
        OracleEngine.elapsedMetrics(samples, metrics);
        assertThat(metrics).containsEntry("wallMs", 5.5).containsEntry("p95Ms", 10d).containsEntry("medianMs", 5.5);
        assertThat(samples.getFirst()).isEqualTo(10d);
    }

    @Test
    void checksTenMillionCapacityAndCancelBeforeMutation() throws SQLException {
        var large = new Spec("customer", 10_000_000, "uniform", "SELECT", "customer", "NONE", "common",
            5, List.of(List.of("customer_id")));
        assertThat(Orders.requiredBytes(large, false)).isGreaterThan(5_000_000_000L);
        assertThat(Orders.requiredBytes(large, true)).isLessThan(Orders.requiredBytes(large, false));
        var db = mock(LabSession.class);
        when(db.number(Orders.FREE_BYTES)).thenReturn(null);
        assertThatThrownBy(() -> new Orders(db, 0).prepare(large, new ArrayList<>()))
            .isInstanceOf(IllegalStateException.class).hasMessageContaining("LAB_ORACLE_FREE_MB");
        assertThatThrownBy(() -> new Orders(db, 400).prepare(large, new ArrayList<>()))
            .isInstanceOf(IllegalStateException.class).hasMessageContaining("부족");
        verify(db, never()).execute(anyString());
        var progress = mock(Progress.class);
        when(progress.cancelled()).thenReturn(true);
        var session = new LabSession(null, progress, LabTables.ADMIN);
        assertThatThrownBy(() -> new Orders(session, 0).prepare(large, new ArrayList<>()))
            .isInstanceOf(CancellationException.class);
    }

    @Test
    void refusesUnmarkedScratchTableEvenWhenTheNameMatches() throws SQLException {
        var db = mock(LabSession.class);
        when(db.number("SELECT COUNT(*) FROM user_tables WHERE table_name='{orders}'")).thenReturn(1L);
        var small = spec("SELECT", "status", "NONE", List.of());
        assertThatThrownBy(() -> new Orders(db, 0).prepare(small, new ArrayList<>()))
            .isInstanceOf(IllegalStateException.class).hasMessageContaining("보호");
        verify(db, never()).execute(anyString());
    }

    @Test
    void rollsBackExplainRowsAndDoesNotTreatAnEstimateAsObserved() throws SQLException {
        var db = mock(LabSession.class);
        var step = new Step(0, null, "SORT ORDER BY", null, 80L, null, 5d);
        doReturn(List.of(step)).when(db).query(contains("FROM plan_table"), any(), anyString());
        doReturn("estimated").when(db).query(contains("DBMS_XPLAN.DISPLAY("), any(), anyString());
        Map<String, Double> metrics = new HashMap<>();
        var stats = new OracleStats(db, new ArrayList<>());
        var plan = stats.plan(List.of(), List.of(), 5, metrics, "SELECT 1 FROM dual");
        assertThat(plan.estimated()).isTrue();
        assertThat(plan.steps()).containsExactly(step);
        assertThat(plan.steps().getFirst().actualRows()).isNull();
        assertThat(metrics).isEmpty();
        verify(db).rollback();
        var baseline = new Variant(List.of(), metrics, List.of(), plan.steps(), plan.text(), List.of());
        var observed = new Step(0, null, "INDEX RANGE SCAN", "LAB_TRIAL_IDX", 100L, 100L, 1d);
        assertThat(OracleEngine.explain(LabTables.ADMIN, List.of("customer_id"), metrics, List.of(observed), baseline))
            .noneMatch(message -> message.contains("정렬 연산"));
    }

    @Test
    void interpretsObservedOperationsRatherThanAssumingEveryIndexIsUsed() {
        var full = new Step(1, 0, "TABLE ACCESS FULL", "LAB_ORDERS", 1000L, 900L, 2d);
        var sort = new Step(0, null, "WINDOW SORT PUSHED RANK", null, 100L, 100L, 3d);
        var baseline = new Variant(List.of(), Map.of("wallMs", 8d), List.of(), List.of(sort, full), "", List.of());
        var columns = List.of("customer_id", "order_date");
        var metrics = Map.of("wallMs", 2d, "selectivity", 0.5);
        assertThat(OracleEngine.explain(LabTables.ADMIN, columns, metrics, List.of(sort, full), baseline))
            .anyMatch(message -> message.contains("전체 스캔"))
            .noneMatch(message -> message.contains("정렬 연산"));
        var index = new Step(1, 0, "INDEX RANGE SCAN", "LAB_TRIAL_IDX", 100L, 100L, 1d);
        assertThat(OracleEngine.explain(LabTables.ADMIN, columns, metrics, List.of(index), baseline))
            .anyMatch(message -> message.contains("75.0%"))
            .anyMatch(message -> message.contains("정렬 연산"));
        assertThat(OracleEngine.explain(LabTables.ADMIN, columns, metrics, List.of(), baseline))
            .noneMatch(message -> message.contains("정렬 연산") || message.contains("전체 스캔"));
    }
}
