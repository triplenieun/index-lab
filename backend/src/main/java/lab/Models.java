package lab;

import java.util.List;
import java.util.Map;

public final class Models {
    private Models() {}

    public record Spec(String scenario, int size, String distribution, String operation,
                       String predicate, String sort, String value, int repetitions,
                       List<List<String>> indexes,
                       @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
                       String projection) {
        // Older stored designs and their guest cache keys omit the default projection.
        public Spec(String scenario, int size, String distribution, String operation,
                    String predicate, String sort, String value, int repetitions, List<List<String>> indexes) {
            this(scenario, size, distribution, operation, predicate, sort, value, repetitions, indexes, null);
        }
    }
    public record Preview(String sql, List<String> ddl, String expectation) {}
    public record Step(int id, Integer parentId, String operation, String objectName,
                       Long estimatedRows, Long actualRows, Double cost) {}
    public record Variant(List<String> columns, Map<String, Double> metrics, List<Double> samples,
                          List<Step> plan, String planText, List<String> insights) {}
    public record Benchmark(Preview preview, List<Variant> variants, List<String> warnings) {}
    public record Probe(boolean connected, Map<String, Boolean> capabilities, String message) {}

    public interface Progress {
        void report(int percent, String message);
        boolean cancelled();
    }
}
