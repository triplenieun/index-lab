package lab;

import com.oracle.bmc.monitoring.model.AggregatedDatapoint;
import com.oracle.bmc.monitoring.model.MetricData;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Date;
import java.util.List;
import java.util.Map;
import java.util.function.BiFunction;

import static org.assertj.core.api.Assertions.assertThat;

class DatabaseCpuTest {
    private static final String DB = "ocid1.autonomousdatabase.oc1.test";

    private DatabaseCpu monitor(BiFunction<String, Instant, List<MetricData>> response) {
        return new DatabaseCpu(null, "compartment", DB, "ap-tokyo-1") {
            @Override
            List<MetricData> metrics(String name, String interval, String aggregation, Instant start, Instant end) {
                assertThat(interval).isEqualTo("1h");
                assertThat(aggregation).isEqualTo("max");
                assertThat(end).isEqualTo(end.truncatedTo(ChronoUnit.HOURS));
                assertThat(start).isEqualTo(end.minus(2, ChronoUnit.HOURS));
                return response.apply(name, end);
            }
        };
    }

    private static AggregatedDatapoint sample(Instant at, double gb) {
        return AggregatedDatapoint.builder().timestamp(Date.from(at)).value(gb).build();
    }

    private static MetricData series(String name, AggregatedDatapoint... points) {
        return MetricData.builder().namespace("oci_autonomous_database").name(name)
                .dimensions(Map.of("resourceId", DB)).aggregatedDatapoints(List.of(points)).build();
    }

    @Test
    void newestMatchedHourWinsWithDecimalCapacityCapAndThreeGiBReserve() {
        var db = monitor((name, end) -> List.of(series(name,
                sample(end, name.equals("StorageMax") ? 100 : 2),
                sample(end.minusSeconds(3600), name.equals("StorageMax") ? 10 : 1))));
        assertThat(db.storageHeadroomMiB()).isEqualTo(13_953);
    }

    @Test
    void acceptsUppercaseOcidInTheFilteredAdbStream() {
        var db = monitor((name, end) -> List.of(series(name, sample(end, name.equals("StorageMax") ? 20 : 6))
                .toBuilder().dimensions(Map.of("resourceId", DB.toUpperCase(java.util.Locale.ROOT))).build()));
        assertThat(db.storageHeadroomMiB()).isEqualTo(9_857);
    }

    @Test
    void waitsForMatchingUsageInsteadOfCombiningDifferentHours() {
        var db = monitor((name, end) -> List.of(name.equals("StorageMax")
                ? series(name, sample(end, 20), sample(end.minusSeconds(3600), 10))
                : series(name, sample(end.minusSeconds(3600), 1))));
        assertThat(db.storageHeadroomMiB()).isEqualTo(5_440);
        assertThat(monitor((name, end) -> List.of(name.equals("StorageMax")
                ? series(name, sample(end, 20)) : series(name, sample(end.minusSeconds(3600), 1))))
                .storageHeadroomMiB()).isZero();
    }

    @Test
    void rejectsStaleIncompleteAmbiguousAndInvalidMeasurements() {
        for (int seconds : new int[] {-7200, -10800, 3600, -10}) {
            assertThat(monitor((name, end) -> List.of(series(name,
                    sample(end.plusSeconds(seconds), name.equals("StorageMax") ? 20 : 1))))
                    .storageHeadroomMiB()).isZero();
        }
        for (double usage : new double[] {-1, Double.NaN, Double.POSITIVE_INFINITY, 16, 21}) {
            assertThat(monitor((name, end) -> List.of(series(name,
                    sample(end, name.equals("StorageMax") ? 20 : usage))))
                    .storageHeadroomMiB()).isZero();
        }
        assertThat(monitor((name, end) -> List.of(name.equals("StorageMax")
                ? series(name, sample(end, 20)) : series(name, sample(end, 1), sample(end, 2))))
                .storageHeadroomMiB()).isZero();
        assertThat(monitor((name, end) -> List.of(name.equals("StorageMax")
                ? series(name, sample(end, 20)) : series(name, sample(end, 1)).toBuilder()
                .dimensions(Map.of("resourceId", "other")).build())).storageHeadroomMiB()).isZero();
    }

    @Test
    void missingConfigurationNoSamplesOrOciFailureFailsClosed() {
        assertThat(new DatabaseCpu(null, "", "", "").storageHeadroomMiB()).isZero();
        assertThat(monitor((name, end) -> List.of()).storageHeadroomMiB()).isZero();
        assertThat(monitor((name, end) -> { throw new IllegalStateException(); })
                .storageHeadroomMiB()).isZero();
    }
}
