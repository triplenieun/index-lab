package lab.oracle;

import lab.Models.Spec;

import java.sql.SQLException;
import java.util.List;

/** Owns only the marked scratch table and its one transient index. */
final class Orders {
    static final String FREE_BYTES = """
        SELECT (m.tablespace_size-m.used_space)*t.block_size
        FROM dba_tablespace_usage_metrics m JOIN dba_tablespaces t ON m.tablespace_name=t.tablespace_name
        WHERE m.tablespace_name='DATA'""";
    private static final String MARKER = "Index Lab scratch v1:";
    private static final long MB = 1024L * 1024;
    private final LabSession session;
    private final long operatorFreeMb;
    private final java.util.function.LongSupplier storage;

    Orders(LabSession session, long operatorFreeMb) {
        this(session, operatorFreeMb, () -> 0L);
    }

    Orders(LabSession session, long operatorFreeMb, java.util.function.LongSupplier storage) {
        this.session = session;
        this.operatorFreeMb = operatorFreeMb;
        this.storage = storage;
    }

    void prepare(Spec spec, List<String> warnings) throws SQLException {
        session.report(3, "실습 테이블과 저장 공간 확인");
        String signature = MARKER + spec.size() + "-" + spec.distribution();
        String description = session.query(
            "SELECT comments FROM user_tab_comments WHERE table_name='{orders}'",
            rs -> rs.next() ? rs.getString(1) : null);
        boolean exists = session.number("SELECT COUNT(*) FROM user_tables WHERE table_name='{orders}'") > 0;
        // A cancellation between CREATE and COMMENT can leave a table with no comment.
        // Recover only if the versioned ownership constraint was created atomically with it.
        boolean interruptedCreation = exists && description == null && session.number("""
            SELECT COUNT(*) FROM user_constraints WHERE table_name='{orders}'
            AND constraint_name='{orders}_OWNED_V1' AND constraint_type='C'""") == 1;
        if (exists && !interruptedCreation && (description == null || !description.startsWith(MARKER))) {
            throw new IllegalStateException("실습 테이블 소유 표시가 없어 기존 테이블을 보호하기 위해 중단했습니다.");
        }
        if (exists) {
            dropTrialIndex(session);
            if (session.number("""
                SELECT COUNT(*) FROM user_indexes WHERE table_name='{orders}'
                AND index_name <> '{orders}_PK'""") > 0) {
                throw new IllegalStateException("예상하지 못한 인덱스가 있습니다. 실험용 테이블을 확인하세요.");
            }
        }
        boolean reuse = signature.equals(description)
            && session.number("SELECT COUNT(*) FROM {orders}") == spec.size();
        checkSpace(spec, reuse, warnings);
        if (reuse) {
            session.report(36, "같은 분포의 기존 데이터 재사용");
            return;
        }
        if (!exists) {
            session.execute("""
                CREATE TABLE {orders} (
                  order_id NUMBER(12) CONSTRAINT {orders}_PK PRIMARY KEY,
                  customer_id NUMBER(10) NOT NULL, product_id NUMBER(10) NOT NULL,
                  status VARCHAR2(12) NOT NULL, order_date DATE NOT NULL,
                  amount NUMBER(12) NOT NULL, region VARCHAR2(12) NOT NULL, description VARCHAR2(120),
                  CONSTRAINT {orders}_OWNED_V1 CHECK (order_id > 0)
                ) TABLESPACE DATA""");
        }
        // Leave this marker on a partial load. Retrying always starts from a clean table.
        session.execute("COMMENT ON TABLE {orders} IS '" + MARKER + "loading'");
        if (exists) session.execute("TRUNCATE TABLE {orders} DROP STORAGE");
        int batch = 50_000;
        String insert = ExperimentSql.populate(spec.distribution());
        for (int i = 0; i < spec.size(); i += batch) {
            session.report(5 + 30 * i / spec.size(), "주문 생성 " + i + " / " + spec.size());
            session.execute(insert, i, batch);
            session.commit();
        }
        if (session.number("SELECT COUNT(*) FROM {orders}") != spec.size()) {
            throw new IllegalStateException("생성된 주문 건수가 일치하지 않습니다.");
        }
        session.execute("COMMENT ON TABLE {orders} IS '" + signature + "'");
    }

    private void checkSpace(Spec spec, boolean reuse, List<String> warnings) throws SQLException {
        if (spec.size() < 10_000_000) return;
        Long free = null;
        try {
            free = session.number(FREE_BYTES);
        } catch (SQLException unavailable) {
            session.check();
        }
        if (operatorFreeMb > 0) {
            long configured = Math.multiplyExact(operatorFreeMb, MB);
            if (free == null) warnings.add("관리자가 확인한 DATA 잔여 공간 기준으로 실행했습니다.");
            free = free == null ? configured : Math.min(configured, free);
        }
        if (free == null) {
            long observed = storage.getAsLong();
            if (observed > 0) {
                free = Math.multiplyExact(observed, MB);
                warnings.add("DB 전체 여유 공간은 OCI의 시간별 최대 사용량에 여유분 3 GiB를 더해 계산했습니다. 계정 할당량은 실행 직전에 확인했습니다.");
            }
        }
        if (free == null) {
            throw new IllegalStateException("DATA 잔여 공간을 확인할 수 없어 1천만 건 생성을 중단했습니다. LAB_ORACLE_FREE_MB를 확인하세요.");
        }
        Long quota = session.number("""
            SELECT CASE WHEN max_bytes < 0 THEN 9223372036854775807 ELSE max_bytes-bytes END
            FROM user_ts_quotas WHERE tablespace_name='DATA'""");
        long needed = requiredBytes(spec, reuse);
        if (Math.min(free, quota == null ? 0L : quota) < needed) {
            throw new IllegalStateException("DATA 잔여 공간 또는 계정 할당량 부족. 최소 " + (needed / MB + 1) + " MB가 필요합니다.");
        }
    }

    static long requiredBytes(Spec spec, boolean reuse) {
        // Reserve 384 B per row for table + PK, 160 B for the largest candidate, plus headroom.
        long bytesPerRow = (reuse ? 0 : 384) + (spec.indexes().isEmpty() ? 0 : 160);
        return spec.size() * bytesPerRow + 512 * MB;
    }

    static void gatherStats(LabSession session) throws SQLException {
        session.execute("""
            BEGIN
              DBMS_STATS.GATHER_TABLE_STATS(ownname => USER, tabname => '{orders}',
                estimate_percent => DBMS_STATS.AUTO_SAMPLE_SIZE,
                method_opt => 'FOR ALL COLUMNS SIZE 1 FOR COLUMNS SIZE 254 status, region, customer_id',
                degree => 1, cascade => TRUE, no_invalidate => FALSE);
            END;""");
    }

    static void dropTrialIndex(LabSession session) throws SQLException {
        if (session.number("""
            SELECT COUNT(*) FROM user_indexes
            WHERE index_name='{trial_index}' AND table_name='{orders}'""") != 0) {
            session.execute("DROP INDEX {trial_index}");
        }
    }
}
