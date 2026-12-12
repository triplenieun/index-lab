package lab.oracle;

import lab.Models.*;
import org.junit.jupiter.api.Test;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class GuestOracleEngineTest {
    private final OracleEngine engine = spy(new OracleEngine("", "INDEX_LAB", "", 0));
    private final Progress progress = mock(Progress.class);

    private static Spec spec(String scenario, int size, String operation, int repetitions, String distribution) {
        return new Spec(scenario, size, distribution, operation, "status", "NONE", "rare", repetitions,
            List.of(List.of("status", "amount")));
    }

    @Test
    void rejectsOutOfScopeGuestJobsBeforeOpeningOracle() throws SQLException {
        var invalid = List.of(
            spec("skew", 1_000_000, "SELECT", 5, "skewed"),
            spec("skew", 10_000_000, "SELECT", 5, "skewed"),
            spec("skew", 100_000, "SELECT", 10, "uniform"),
            spec("skew", 100_000, "SELECT", 30, "uniform"),
            spec("customer", 100_000, "INSERT", 5, "uniform"),
            spec("customer", 100_000, "UPDATE", 5, "uniform"),
            spec("write", 100_000, "SELECT", 5, "uniform"),
            new Spec("customer", 100_000, "uniform", "SELECT", "customer", "NONE", "common", 5,
                List.of(List.of("status) DROP TABLE x --"))));
        for (var request : invalid) {
            assertThatIllegalArgumentException().isThrownBy(() -> engine.previewGuest(request));
            assertThatIllegalArgumentException().isThrownBy(() -> engine.runGuest(request, progress));
        }
        verify(engine, never()).open();
        assertThat(engine.preview(invalid.getFirst()).sql()).contains("FROM LAB_ORDERS");
    }

    @Test
    void createsAndRebuildsOnlyGuestObjectsIncludingDiagnosticsAndCleanup() throws SQLException {
        var db = mock(Connection.class);
        var issued = new ArrayList<String>();
        doReturn(db).when(engine).open();
        var uniform = spec("selectivity", 100_000, "SELECT", 5, "uniform");
        var skewed = spec("skew", 100_000, "SELECT", 5, "skewed");
        var preview = engine.previewGuest(uniform);
        assertThat(preview.sql()).contains("FROM LAB_GUEST_ORDERS", "status = 'CANCELLED'");
        assertThat(preview.ddl()).containsExactly("CREATE INDEX LAB_GUEST_IDX ON LAB_GUEST_ORDERS (status, amount)");

        // The first job creates its dataset. The second sees it with the old distribution.
        when(db.prepareStatement(anyString())).thenAnswer(call -> {
            String sql = call.getArgument(0);
            issued.add(sql);
            var statement = mock(PreparedStatement.class);
            if (sql.contains("FROM v$") || sql.contains("DBMS_XPLAN")) {
                when(statement.executeQuery()).thenThrow(new SQLException("unavailable"));
            } else {
                var rows = mock(ResultSet.class);
                when(statement.executeQuery()).thenReturn(rows);
                boolean tableExists = issued.stream().anyMatch(s -> s.startsWith("CREATE TABLE"));
                boolean hasRow = !sql.contains("FROM user_tab_comments") || tableExists;
                when(rows.next()).thenReturn(hasRow, false);
                if (sql.contains("FROM user_tab_comments")) {
                    when(rows.getString(1)).thenReturn("Index Lab scratch v1:100000-uniform");
                } else if (sql.contains("SESSION_USER") || sql.contains("WHERE index_name='LAB_GUEST_IDX'")) {
                    when(rows.getLong(1)).thenReturn(1L);
                } else if (sql.contains("FROM user_tables")) {
                    when(rows.getLong(1)).thenReturn(tableExists ? 1L : 0L);
                } else if (sql.startsWith("SELECT COUNT(*) FROM LAB_GUEST_ORDERS")) {
                    when(rows.getLong(1)).thenReturn(100_000L);
                } else if (sql.contains("FROM plan_table")) {
                    when(rows.getString(3)).thenReturn("TABLE ACCESS FULL");
                    when(rows.getString(4)).thenReturn("LAB_GUEST_ORDERS");
                }
            }
            return statement;
        });

        for (var request : List.of(uniform, skewed)) {
            var result = engine.runGuest(request, progress);
            assertThat(result.preview()).isEqualTo(engine.previewGuest(request));
            assertThat(result.variants()).hasSize(2).allSatisfy(variant -> {
                assertThat(variant.samples()).hasSize(5);
                assertThat(variant.planText()).startsWith("[EXPLAIN PLAN]");
                assertThat(variant.plan().getFirst().objectName()).isEqualTo("LAB_GUEST_ORDERS");
                assertThat(variant.plan().getFirst().actualRows()).isNull();
            });
        }
        assertThat(issued).allSatisfy(sql -> assertThat(sql).doesNotContain("LAB_ORDERS", "LAB_TRIAL_IDX", "{"));
        assertThat(issued)
            .anyMatch(s -> s.startsWith("CREATE TABLE LAB_GUEST_ORDERS") && s.contains("LAB_GUEST_ORDERS_PK")
                && s.contains("LAB_GUEST_ORDERS_OWNED_V1"))
            .anyMatch(s -> s.startsWith("INSERT INTO LAB_GUEST_ORDERS"))
            .anyMatch(s -> s.contains("tabname => 'LAB_GUEST_ORDERS'"))
            .anyMatch(s -> s.contains("i.table_name='LAB_GUEST_ORDERS' AND i.index_name='LAB_GUEST_IDX'"))
            .anyMatch(s -> s.startsWith("EXPLAIN PLAN") && s.contains("FROM LAB_GUEST_ORDERS"))
            .contains("TRUNCATE TABLE LAB_GUEST_ORDERS DROP STORAGE", preview.ddl().getFirst());
        assertThat(issued.getLast()).isEqualTo("DROP INDEX LAB_GUEST_IDX");
    }

    @Test
    void recognizesAnObservedGuestIndexInTheAnalysis() {
        var step = new Step(1, 0, "INDEX RANGE SCAN", "LAB_GUEST_IDX", 2L, 1L, 1d);
        assertThat(OracleEngine.explain(LabTables.GUEST, List.of("status"),
            java.util.Map.of("selectivity", 1d), List.of(step), null))
            .anyMatch(note -> note.contains("보조 인덱스 탐색"));
    }
}
