package lab.oracle;

import lab.Models.Preview;
import lab.Models.Spec;

import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** All identifiers and conditions are built from this closed vocabulary. */
final class ExperimentSql {
    private static final Map<String, String> LESSONS = Map.of(
        "customer", "소수 고객의 주문을 찾을 때 전체 스캔보다 고객 번호 인덱스가 읽는 블록을 줄이는지 확인하세요.",
        "selectivity", "조건을 만족하는 주문이 많으면 인덱스와 테이블을 오가는 비용 때문에 전체 스캔이 유리할 수 있어요.",
        "composite", "동등 조건인 고객 번호를 기간 범위 앞에 놓으면 탐색 범위가 얼마나 줄어드는지 확인하세요.",
        "covering", "조건과 집계에 필요한 컬럼이 모두 인덱스에 있으면 테이블 접근을 생략할 수 있어요.",
        "sort", "고객 번호 뒤에 주문 일자를 두면 날짜순으로 첫 100건을 읽고 바로 멈출 수 있는지 확인하세요.",
        "function", "같은 날짜를 범위 조건과 TRUNC 함수 조건으로 각각 실행하고 날짜 인덱스의 접근 방식을 비교하세요.",
        "skew", "같은 인덱스에서 흔한 값과 희귀한 값을 바꾸면 행 수 추정과 접근 방식이 바뀔 수 있어요.",
        "write", "추가한 인덱스를 관리하는 비용이 쓰기 시간과 리두 로그 크기에 어떻게 반영되는지 확인하세요."
    );
    private static final Set<String> COLUMNS = Set.of("order_id", "customer_id", "product_id",
        "status", "order_date", "amount", "region");

    static Preview preview(Spec spec, LabTables tables) {
        if (spec == null || spec.scenario() == null || !LESSONS.containsKey(spec.scenario())
            || !Set.of(100_000, 1_000_000, 10_000_000).contains(spec.size())
            || !Set.of(5, 10, 30).contains(spec.repetitions())
            || !oneOf(spec.distribution(), "uniform", "skewed")
            || !oneOf(spec.operation(), "SELECT", "INSERT", "UPDATE")
            || !oneOf(spec.predicate(), "customer", "customer_date", "date", "date_function", "amount", "status", "region")
            || !oneOf(spec.sort(), "ASC", "DESC", "NONE") || !oneOf(spec.value(), "common", "rare")) {
            throw new IllegalArgumentException("실험 설정을 확인하세요.");
        }
        if (tables == LabTables.GUEST && (spec.size() != 100_000 || spec.repetitions() != 5
                || !spec.operation().equals("SELECT") || spec.scenario().equals("write"))) {
            throw new IllegalArgumentException("방문자 실험은 조회 시나리오에서 10만 건을 대상으로 SELECT를 5회 측정합니다.");
        }
        if (spec.projection() != null && !("product".equals(spec.projection()) &&
                "SELECT".equals(spec.operation()) && "amount".equals(spec.predicate()) && "NONE".equals(spec.sort()))) {
            throw new IllegalArgumentException("상품 번호 집계는 정렬 없는 금액 범위 조회에서만 지원합니다.");
        }
        var indexes = spec.indexes();
        if (indexes == null || indexes.size() > 2 || new HashSet<>(indexes).size() != indexes.size()) {
            throw new IllegalArgumentException("서로 다른 인덱스를 최대 두 개 선택하세요.");
        }
        for (var columns : indexes) {
            if (List.of("order_id").equals(columns)) {
                throw new IllegalArgumentException("주문 번호에는 이미 기본키 인덱스가 있어요. 다른 컬럼을 추가하세요.");
            }
            if (columns == null || columns.isEmpty() || columns.size() > 4
                || columns.stream().anyMatch(c -> c == null || !COLUMNS.contains(c))
                || new HashSet<>(columns).size() != columns.size()) {
                throw new IllegalArgumentException("인덱스마다 허용된 컬럼을 중복 없이 1~4개 선택하세요.");
            }
        }
        String sql = switch (spec.operation()) {
            case "INSERT" -> """
                INSERT INTO {orders} (order_id, customer_id, product_id, status, order_date, amount, region, description)
                SELECT order_id + %d, customer_id, product_id, status, order_date + 365, amount, region, description
                FROM {orders} WHERE order_id BETWEEN 1 AND 1000""".formatted(spec.size());
            case "UPDATE" -> """
                UPDATE {orders}
                SET amount = amount + 100, status = CASE status WHEN 'COMPLETE' THEN 'PENDING' ELSE 'COMPLETE' END
                WHERE order_id BETWEEN 1 AND 1000""";
            default -> spec.sort().equals("NONE")
                ? "SELECT COUNT(*) AS matched_rows, SUM(amount) AS total_amount"
                    + (spec.projection() == null ? "" : ", MAX(product_id) AS max_product_id")
                    + "\nFROM {orders}\nWHERE " + where(spec)
                : "SELECT customer_id, order_date, amount\nFROM {orders}\nWHERE " + where(spec)
                    + "\nORDER BY order_date " + spec.sort() + " FETCH FIRST 100 ROWS ONLY";
        };
        String lesson = spec.operation().equals("SELECT") ? LESSONS.get(spec.scenario()) : LESSONS.get("write");
        if (spec.projection() != null) lesson = "상품 번호도 필요해 금액 인덱스만으로 집계를 마칠 수 없어요. 금액 하한만 바꿔 일치 건수와 읽기 비용을 비교하세요.";
        return new Preview(tables.render(sql), indexes.stream().map(columns ->
            tables.render("CREATE INDEX {trial_index} ON {orders} (" + String.join(", ", columns) + ")")).toList(), lesson);
    }

    private static boolean oneOf(String value, String... choices) {
        return value != null && List.of(choices).contains(value);
    }

    static String where(Spec spec) {
        boolean rare = spec.value().equals("rare");
        String customer = "customer_id = " + (rare ? 7351 : 42);
        return switch (spec.predicate()) {
            case "customer" -> customer;
            case "customer_date" -> customer + " AND order_date >= DATE '2025-04-01' AND order_date < DATE '2025-07-01'";
            case "date" -> "order_date >= DATE '2025-06-15' AND order_date < DATE '2025-06-16'";
            case "date_function" -> "TRUNC(order_date) = DATE '2025-06-15'";
            case "amount" -> "amount >= " + (rare ? 99900 : 10000) + " AND amount < 100000";
            case "status" -> "status = '" + (rare ? "CANCELLED" : "COMPLETE") + "'";
            case "region" -> "region = '" + (rare ? "JEJU" : "SEOUL") + "'";
            default -> throw new IllegalArgumentException("지원하지 않는 조회 조건입니다.");
        };
    }

    // Different hash seeds prevent accidental correlation between the skewed attributes.
    // 104729 is coprime to 31536000, so each row has a unique date at second precision.
    static String populate(String distribution) {
        boolean skewed = distribution.equals("skewed");
        String customer = skewed
            ? "CASE WHEN ORA_HASH(n,99,11) < 30 THEN 42 ELSE ORA_HASH(n,9999,17)+1 END"
            : "ORA_HASH(n,9999,17)+1";
        String status = skewed
            ? "CASE WHEN ORA_HASH(n,99,23) < 80 THEN 'COMPLETE' WHEN ORA_HASH(n,99,23) < 99 THEN 'PENDING' ELSE 'CANCELLED' END"
            : "DECODE(ORA_HASH(n,2,23),0,'COMPLETE',1,'PENDING','CANCELLED')";
        String region = skewed
            ? "CASE WHEN ORA_HASH(n,99,29) < 65 THEN 'SEOUL' WHEN ORA_HASH(n,99,29) < 99 THEN 'BUSAN' ELSE 'JEJU' END"
            : "DECODE(ORA_HASH(n,2,29),0,'SEOUL',1,'BUSAN','JEJU')";
        return """
            INSERT INTO {orders} (order_id, customer_id, product_id, status, order_date, amount, region, description)
            SELECT n, %s, ORA_HASH(n,4999,31)+1, %s,
              DATE '2025-01-01' + MOD(n*104729,31536000)/86400,
              ORA_HASH(n,99999,37)+1, %s, RPAD('Order-'||TO_CHAR(n),96,'x')
            FROM (SELECT LEVEL + ? n FROM dual CONNECT BY LEVEL <= ?)""".formatted(customer, status, region);
    }

    private ExperimentSql() {}
}
