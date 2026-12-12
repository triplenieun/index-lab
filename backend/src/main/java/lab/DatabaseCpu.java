package lab;

import com.oracle.bmc.ClientConfiguration;
import com.oracle.bmc.auth.InstancePrincipalsAuthenticationDetailsProvider;
import com.oracle.bmc.monitoring.MonitoringClient;
import com.oracle.bmc.monitoring.model.MetricData;
import com.oracle.bmc.monitoring.model.SummarizeMetricsDataDetails;
import com.oracle.bmc.monitoring.requests.SummarizeMetricsDataRequest;
import com.oracle.bmc.retrier.RetryConfiguration;
import jakarta.annotation.PreDestroy;
import lab.RunStore.CpuPoint;
import lab.RunStore.Window;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

@Component
class DatabaseCpu {
    private static final Logger log = LoggerFactory.getLogger(DatabaseCpu.class);
    private static final String NAMESPACE = "oci_autonomous_database";
    private final RunStore store;
    private final String compartment;
    private final String database;
    private final String region;
    private MonitoringClient client;

    DatabaseCpu(RunStore store, @Value("${lab.oci.compartment-id}") String compartment,
                @Value("${lab.oci.database-id}") String database, @Value("${lab.oci.region}") String region) {
        this.store = store;
        this.compartment = compartment;
        this.database = database;
        this.region = region;
    }

    boolean configured() {
        return !region.isBlank() && !compartment.isBlank() && database.matches("ocid1[.]autonomousdatabase[.][A-Za-z0-9._-]+");
    }

    boolean probe() {
        if (!configured()) return false;
        Instant now = Instant.now();
        try {
            return !query(now.minusSeconds(900), now).isEmpty();
        } catch (RuntimeException failure) {
            log.warn("OCI Monitoring probe failed: {}", failure.getClass().getSimpleName());
            return false;
        }
    }

    // This is a second guard alongside Oracle's live schema quota. Missing measurements
    // must never be interpreted as an empty database.
    long storageHeadroomMiB() {
        if (!configured()) return 0;
        Instant end = Instant.now().truncatedTo(ChronoUnit.HOURS);
        Instant start = end.minus(2, ChronoUnit.HOURS);
        try {
            var capacity = storageSeries("StorageMax", start, end);
            var usage = storageSeries("StorageUsed", start, end);
            for (Instant hour = end; hour.isAfter(start); hour = hour.minus(1, ChronoUnit.HOURS)) {
                if (!capacity.containsKey(hour) || !usage.containsKey(hour)) continue;
                double limit = Math.min(20d, capacity.get(hour));
                double used = usage.get(hour);
                if (used >= limit) return 0;
                // Budget decimal GB for capacity, charge the larger binary GB for use,
                // then hold back another 3 GiB because storage samples are hourly.
                long availableBytes = (long) Math.floor(limit * 1_000_000_000d)
                        - (long) Math.ceil(used * (1L << 30)) - (3L << 30);
                return Math.max(0L, availableBytes) / (1L << 20);
            }
        } catch (RuntimeException failure) {
            log.warn("OCI storage check unavailable: {}", failure.getClass().getSimpleName());
        }
        return 0;
    }

    private Map<Instant, Double> storageSeries(String name, Instant start, Instant end) {
        var items = metrics(name, "1h", "max", start, end);
        if (items.size() != 1) return Map.of();
        var series = items.getFirst();
        if (!NAMESPACE.equalsIgnoreCase(series.getNamespace()) || !name.equalsIgnoreCase(series.getName())
                || series.getDimensions() == null) return Map.of();
        var ids = series.getDimensions().entrySet().stream()
                .filter(pair -> "resourceId".equalsIgnoreCase(pair.getKey())).toList();
        // The ADB metric stream can uppercase the OCID, even for an exact resourceId filter.
        if (ids.size() != 1 || !database.equalsIgnoreCase(ids.getFirst().getValue())) return Map.of();
        Map<Instant, Double> values = new HashMap<>();
        for (var point : series.getAggregatedDatapoints()) {
            Instant at = point.getTimestamp().toInstant();
            // OCI timestamps aggregated points at the end of each interval.
            if (!at.isAfter(start) || at.isAfter(end)) continue;
            Double value = point.getValue();
            if (!at.equals(at.truncatedTo(ChronoUnit.HOURS)) || value == null
                    || !Double.isFinite(value) || value < 0 || ("StorageMax".equals(name) && value == 0)) return Map.of();
            Double previous = values.put(at, value);
            if (previous != null && !previous.equals(value)) return Map.of();
        }
        return values;
    }

    // OCI publishes per-minute samples after the SQL run. This queue survives app restarts.
    @Scheduled(initialDelay = 15000, fixedDelay = 45000)
    void refresh() {
        for (Window window : store.pending()) {
            Instant now = Instant.now();
            if (!configured()) {
                store.saveCpu(window.id(), List.of(), false, "측정 불가 · OCI Monitoring 미설정");
                continue;
            }
            boolean expired = now.isAfter(window.end().plusSeconds(900));
            try {
                var start = window.start().truncatedTo(ChronoUnit.MINUTES);
                var last = window.end().minusNanos(1).truncatedTo(ChronoUnit.MINUTES).plusSeconds(60);
                var end = last.plusSeconds(60);
                var points = query(start.minusSeconds(120), end.isAfter(now) ? now : end);
                boolean overlaps = points.stream().anyMatch(p -> p.at().isAfter(start) && !p.at().isAfter(last));
                boolean complete = overlaps && points.stream().anyMatch(p -> !p.at().isBefore(last));
                if (complete || expired) {
                    String status = overlaps ? "DB 전체 CPU 사용률 · 1분 평균" : "측정 불가 · 해당 시간대 데이터 없음";
                    store.saveCpu(window.id(), overlaps ? points : List.of(), false, status);
                }
            } catch (RuntimeException failure) {
                log.warn("OCI Monitoring unavailable: {}", failure.getClass().getSimpleName());
                if (expired) store.saveCpu(window.id(), List.of(), false, "측정 불가 · OCI Monitoring 조회 실패");
            }
        }
    }

    List<CpuPoint> query(Instant start, Instant end) {
        return metrics("CpuUtilization", "1m", "mean", start, end).stream()
                .flatMap(series -> series.getAggregatedDatapoints().stream())
                .filter(p -> p.getValue() != null && Double.isFinite(p.getValue()))
                .map(p -> new CpuPoint(p.getTimestamp().toInstant(), p.getValue()))
                .sorted(Comparator.comparing(CpuPoint::at)).toList();
    }

    List<MetricData> metrics(String name, String interval, String aggregation, Instant start, Instant end) {
        var details = SummarizeMetricsDataDetails.builder()
                .namespace(NAMESPACE)
                .query(name + "[" + interval + "]{resourceId = \"" + database + "\"}." + aggregation + "()")
                .resolution(interval)
                .startTime(Date.from(start)).endTime(Date.from(end)).build();
        var request = SummarizeMetricsDataRequest.builder()
                .compartmentId(compartment).summarizeMetricsDataDetails(details)
                .retryConfiguration(RetryConfiguration.NO_RETRY_CONFIGURATION).build();
        return client().summarizeMetricsData(request).getItems();
    }

    private synchronized MonitoringClient client() {
        if (client == null) {
            var config = ClientConfiguration.builder().connectionTimeoutMillis(3000).readTimeoutMillis(7000).build();
            client = MonitoringClient.builder().region(region).configuration(config)
                    .build(InstancePrincipalsAuthenticationDetailsProvider.builder().build());
        }
        return client;
    }

    @PreDestroy
    synchronized void close() {
        if (client != null) client.close();
    }
}
