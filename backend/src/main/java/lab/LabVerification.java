package lab;

import lab.Models.Spec;
import org.springframework.context.ApplicationContext;
import java.util.List;

/** Operator-only commissioning check. No network route, arbitrary SQL or implicit publication. */
final class LabVerification {
    private LabVerification() {}

    static void check(ApplicationContext app, String task) {
        var api = app.getBean(LabApi.class);
        var probe = api.probe();
        System.out.println(probe);
        if (!probe.connected()) throw new IllegalStateException("Oracle connection failed");
        if ("storage".equals(task)) {
            var monitor = app.getBean(DatabaseCpu.class);
            long headroom = monitor.storageHeadroomMiB();
            System.out.println("OCI storage headroom after reserve (MiB): " + headroom);
            if (headroom == 0 && monitor.configured()) {
                var end = java.time.Instant.now().truncatedTo(java.time.temporal.ChronoUnit.HOURS);
                for (String metric : List.of("StorageMax", "StorageUsed", "StorageUtilization")) {
                    try {
                        var items = monitor.metrics(metric, "1h", "max", end.minusSeconds(7200), end);
                        System.out.println(metric + " series: " + items.size());
                        for (var item : items) {
                            System.out.println("matched metric=" + metric.equalsIgnoreCase(item.getName())
                                    + " namespace=" + "oci_autonomous_database".equalsIgnoreCase(item.getNamespace())
                                    + " resource=" + app.getEnvironment().getProperty("lab.oci.database-id","").equals(item.getDimensions().get("resourceId"))
                                    + " same case-insensitive=" + app.getEnvironment().getProperty("lab.oci.database-id","").equalsIgnoreCase(item.getDimensions().get("resourceId")));
                            for (var p : item.getAggregatedDatapoints())
                                System.out.println(metric + " " + p.getTimestamp().toInstant() + " " + p.getValue());
                        }
                    } catch (com.oracle.bmc.model.BmcException ex) {
                        System.out.println(metric + " " + ex.getStatusCode() + " " + ex.getServiceCode());
                    }
                }
            }
            return;
        }
        if ("probe".equals(task)) return;
        var coordinator = app.getBean(RunCoordinator.class);
        var store = app.getBean(RunStore.class);
        var simple = List.of("customer_id");
        var ordered = List.of("customer_id", "order_date");
        var byStatus = List.of(List.of("status"), List.of("status", "amount"));
        for (String name : task.split(",")) {
            var spec = switch (name) {
                case "small", "million", "large" -> new Spec("customer",
                        name.equals("small") ? 100_000 : name.equals("million") ? 1_000_000 : 10_000_000,
                        "uniform", "SELECT", "customer", "NONE", "common", 10, List.of(simple, ordered));
                case "composite" -> new Spec(name, 1_000_000, "uniform", "SELECT", "customer_date", "NONE", "common",
                        10, List.of(ordered, List.of("order_date", "customer_id")));
                case "sort" -> new Spec(name, 1_000_000, "uniform", "SELECT", "customer", "DESC", "common", 10,
                        List.of(simple, ordered));
                case "covering" -> new Spec(name, 1_000_000, "uniform", "SELECT", "customer", "NONE", "common", 10,
                        List.of(simple, List.of("customer_id", "amount")));
                case "function", "date" -> new Spec("function", 1_000_000, "uniform", "SELECT",
                        name.equals("date") ? "date" : "date_function", "NONE", "common", 10, List.of(List.of("order_date")));
                case "insert", "update" -> new Spec("write", 1_000_000, "uniform",
                        name.equals("insert") ? "INSERT" : "UPDATE", "customer", "NONE", "common", 10, byStatus);
                case "common", "rare" -> new Spec("skew", 1_000_000, "skewed", "SELECT", "region", "NONE", name, 10,
                        List.of(List.of("region"), List.of("region", "amount")));
                case "selectivity" -> new Spec(name, 1_000_000, "skewed", "SELECT", "status", "NONE", "common", 10, byStatus);
                default -> throw new IllegalArgumentException("Unknown preflight");
            };
            String id = coordinator.start(spec);
            System.out.println("Checking " + name + " " + id);
            String last = "";
            while (true) {
                var detail = store.detail(id, true).orElseThrow();
                var job = detail.summary();
                if (!last.equals(job.message())) System.out.println(job.progress() + "% " + job.message());
                last = job.message();
                if (job.status() == RunStore.Status.COMPLETED) {
                    for (var v : detail.result().variants()) {
                        System.out.println(v.columns() + " " + v.metrics() + " plan nodes=" + v.plan().size());
                    }
                    System.out.println(detail.result().warnings());
                    break;
                }
                if (job.status() == RunStore.Status.FAILED || job.status() == RunStore.Status.CANCELLED)
                    throw new IllegalStateException("Benchmark did not complete");
                try { Thread.sleep(1500); } catch (InterruptedException e) {
                    coordinator.cancel(id);
                    Thread.currentThread().interrupt();
                    return;
                }
            }
        }
    }
}
