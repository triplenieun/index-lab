package lab;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import lab.Models.Benchmark;
import lab.Models.Preview;
import lab.Models.Spec;
import lab.oracle.OracleEngine;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.env.Environment;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

import java.nio.file.Path;
import java.sql.DriverManager;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.hamcrest.Matchers.contains;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.matchesPattern;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doCallRealMethod;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest(properties = {"lab.github.client-id=", "lab.oci.database-id="})
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_EACH_TEST_METHOD)
class GuestApiTest {
    private static final String FIRST_IP = "192.0.2.10";
    private static final String SECOND_IP = "192.0.2.11";
    private static final String GUEST_RUNS = "/api/guest-runs";
    private static final Benchmark RESULT = new Benchmark(new Preview("SELECT 1 FROM dual", List.of(), ""),
            List.of(), List.of());

    @TempDir static Path directory;
    @DynamicPropertySource
    static void sqliteFile(DynamicPropertyRegistry registry) {
        String path = directory.resolve(UUID.randomUUID() + ".sqlite").toString();
        registry.add("lab.db-path", () -> path);
    }

    @Autowired MockMvc http;
    @Autowired ObjectMapper json;
    @Autowired Environment environment;
    @MockitoBean OracleEngine oracle;

    @BeforeEach
    void stubOracle() {
        // Preview validates the full HTTP payload without opening a database connection.
        doCallRealMethod().when(oracle).preview(any());
        doCallRealMethod().when(oracle).previewGuest(any());
        when(oracle.runGuest(any(), any())).thenReturn(RESULT);
    }

    private static Spec spec(String indexedColumn) {
        return new Spec("customer", 100_000, "uniform", "SELECT", "customer", "NONE", "common", 5,
                List.of(List.of(indexedColumn)));
    }

    private record Visitor(String ip, MockHttpSession session, String header, String token) {
        MockHttpServletRequestBuilder visit(MockHttpServletRequestBuilder request) {
            return request.session(session).with(raw -> {
                raw.setRemoteAddr(ip);
                return raw;
            });
        }

        MockHttpServletRequestBuilder authorize(MockHttpServletRequestBuilder request) {
            return visit(request).header(header, token);
        }
    }

    private JsonNode body(MvcResult response) throws Exception {
        return json.readTree(response.getResponse().getContentAsByteArray());
    }

    private Visitor open(String ip, int remaining) throws Exception {
        var session = new MockHttpSession();
        var guest = new Visitor(ip, session, "", "");
        var response = http.perform(guest.visit(get("/api/session")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.admin").value(false))
                .andExpect(jsonPath("$.guestLimit").value(3))
                .andExpect(jsonPath("$.guestRemaining").value(remaining)).andReturn();
        var info = body(response);
        return new Visitor(ip, session, info.get("csrfHeader").asText(), info.get("csrf").asText());
    }

    private MockHttpServletRequestBuilder submit(Visitor guest, Spec spec) throws Exception {
        return guest.authorize(post(GUEST_RUNS)).contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsBytes(spec));
    }

    private String accept(Visitor visitor, Spec spec) throws Exception {
        var accepted = http.perform(submit(visitor, spec)).andExpect(status().isAccepted())
                .andExpect(jsonPath("$.reused").value(false)).andReturn();
        return body(accepted).get("id").asText();
    }

    private void awaitCompleted(Visitor guest, String id) {
        await().atMost(Duration.ofSeconds(5)).untilAsserted(() ->
                http.perform(guest.visit(get("/api/runs/" + id))).andExpect(status().isOk())
                        .andExpect(jsonPath("$.status").value("COMPLETED"))
                        .andExpect(jsonPath("$.guest").value(true)));
    }

    // Age one persisted measurement so both policy boundaries can be tested without sleeping.
    private void ageCompletedRun(String id, Duration age) throws Exception {
        long timestamp = System.currentTimeMillis() - age.toMillis();
        String file = environment.getRequiredProperty("lab.db-path");
        try (var sqlite = DriverManager.getConnection("jdbc:sqlite:" + file);
             var update = sqlite.prepareStatement("UPDATE runs SET created_at=?, finished_at=? WHERE id=?")) {
            update.setLong(1, timestamp - 1);
            update.setLong(2, timestamp);
            update.setString(3, id);
            assertThat(update.executeUpdate()).isOne();
        }
    }

    @Test
    void csrfAndGuestSpecAreCheckedBeforeSchedulingOrCharging() throws Exception {
        var guest = open(FIRST_IP, 3);
        var valid = spec("customer_id");
        byte[] payload = json.writeValueAsBytes(valid);
        http.perform(post("/api/preview").param("guest", "true")
                        .contentType(MediaType.APPLICATION_JSON).content(payload))
                .andExpect(status().isOk()).andExpect(jsonPath("$.sql", containsString("FROM LAB_GUEST_ORDERS")))
                .andExpect(jsonPath("$.ddl[0]", containsString("LAB_GUEST_IDX ON LAB_GUEST_ORDERS")));
        verify(oracle).previewGuest(valid);
        http.perform(guest.visit(post(GUEST_RUNS)).contentType(MediaType.APPLICATION_JSON).content(payload))
                .andExpect(status().isForbidden());
        var otherSession = open(FIRST_IP, 3);
        http.perform(guest.visit(post(GUEST_RUNS)).header(otherSession.header(), otherSession.token())
                        .contentType(MediaType.APPLICATION_JSON).content(payload))
                .andExpect(status().isForbidden());

        ObjectNode allowed = json.valueToTree(valid);
        for (var forbidden : List.of(allowed.deepCopy().put("size", 1_000_000),
                allowed.deepCopy().put("repetitions", 10), allowed.deepCopy().put("operation", "INSERT"),
                allowed.deepCopy().put("operation", "UPDATE"), allowed.deepCopy().put("scenario", "write"))) {
            for (var endpoint : List.of(guest.authorize(post(GUEST_RUNS)), post("/api/preview").param("guest", "true"))) {
                http.perform(endpoint.contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(forbidden)))
                        .andExpect(status().isBadRequest()).andExpect(jsonPath("$.message").isNotEmpty());
            }
        }
        open(FIRST_IP, 3);
        verify(oracle, never()).runGuest(any(), any());
        verify(oracle, never()).run(any(), any());
    }

    @Test
    void onlyLinkedSessionsSeeGuestResultsAndAdminExperimentsStaySeparate() throws Exception {
        var condition = spec("customer_id");
        when(oracle.run(eq(condition), any())).thenReturn(RESULT);
        var admin = user("owner").roles("ADMIN");
        var accepted = http.perform(post("/api/runs").with(admin).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(condition)))
                .andExpect(status().isAccepted()).andReturn();
        String privateId = body(accepted).get("id").asText();
        await().atMost(Duration.ofSeconds(5)).untilAsserted(() ->
                http.perform(get("/api/runs/" + privateId).with(admin)).andExpect(jsonPath("$.status").value("COMPLETED")));

        var guest = open(FIRST_IP, 3);
        String id = accept(guest, condition);
        assertThat(id).isNotEqualTo(privateId);
        awaitCompleted(guest, id);
        http.perform(guest.visit(get("/api/runs"))).andExpect(jsonPath("$[*].id", contains(id)))
                .andExpect(jsonPath("$[0].guest").value(true));
        http.perform(guest.visit(get("/api/runs/" + privateId))).andExpect(status().isNotFound());
        for (var stranger : List.of(open(FIRST_IP, 2), open(SECOND_IP, 3))) {
            http.perform(stranger.visit(get("/api/runs"))).andExpect(jsonPath("$").isEmpty());
            http.perform(stranger.visit(get("/api/runs/" + id))).andExpect(status().isNotFound());
            http.perform(submit(stranger, condition)).andExpect(status().isOk())
                    .andExpect(jsonPath("$.id").value(id)).andExpect(jsonPath("$.reused").value(true));
            awaitCompleted(stranger, id);
            http.perform(stranger.visit(get("/api/runs"))).andExpect(jsonPath("$[*].id", contains(id)));
        }
        open(FIRST_IP, 2);
        open(SECOND_IP, 3);
        http.perform(guest.authorize(post("/api/runs")).contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsBytes(condition))).andExpect(status().isUnauthorized());
        http.perform(guest.authorize(post("/api/runs/" + id + "/cancel"))).andExpect(status().isUnauthorized());
        http.perform(guest.authorize(put("/api/runs/" + id + "/visibility")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"published\":true}")).andExpect(status().isUnauthorized());
        verify(oracle).runGuest(eq(condition), any());
    }

    @Test
    void quotaFollowsIpAcrossSessionsAndAllowsCachedResultsAtTheLimit() throws Exception {
        var first = open(FIRST_IP, 3);
        var firstSpec = spec("status");
        String cachedId = accept(first, firstSpec);
        awaitCompleted(first, cachedId);
        for (String column : List.of("amount", "region")) {
            String id = accept(first, spec(column));
            awaitCompleted(first, id);
        }
        var next = open(FIRST_IP, 0);
        var fourthSpec = spec("order_date");
        var refused = http.perform(submit(next, fourthSpec)).andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.message").isNotEmpty())
                .andExpect(header().string("Retry-After", matchesPattern("[1-9][0-9]*"))).andReturn();
        assertThat(Long.parseLong(refused.getResponse().getHeader("Retry-After"))).isBetween(1L, 3600L);
        http.perform(submit(next, firstSpec)).andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(cachedId)).andExpect(jsonPath("$.reused").value(true));
        var independent = open(SECOND_IP, 3);
        awaitCompleted(independent, accept(independent, fourthSpec));
        open(SECOND_IP, 2);

        ageCompletedRun(cachedId, Duration.ofMinutes(61));
        var afterExpiry = open(FIRST_IP, 1);
        awaitCompleted(afterExpiry, accept(afterExpiry, spec("product_id")));
        open(FIRST_IP, 0);
    }

    @Test
    void cachedMeasurementsExpireAfterTwentyFourHours() throws Exception {
        var guest = open(FIRST_IP, 3);
        var condition = spec("amount");
        String first = accept(guest, condition);
        awaitCompleted(guest, first);
        ageCompletedRun(first, Duration.ofHours(23).plusMinutes(59));
        var reader = open(SECOND_IP, 3);
        http.perform(submit(reader, condition)).andExpect(status().isOk())
                .andExpect(jsonPath("$.reused").value(true)).andExpect(jsonPath("$.id").value(first));
        ageCompletedRun(first, Duration.ofHours(24).plusMinutes(1));
        String replacement = accept(reader, condition);
        assertThat(replacement).isNotEqualTo(first);
        awaitCompleted(reader, replacement);
        open(SECOND_IP, 2);
    }

    @Test
    void failedGuestMeasurementsCanBeRetriedWithoutGrantingAccessToPreviousJob() throws Exception {
        var first = open(FIRST_IP, 3);
        var condition = spec("customer_id");
        when(oracle.runGuest(eq(condition), any())).thenThrow(new IllegalStateException("Oracle unavailable"))
                .thenReturn(RESULT);
        String failed = accept(first, condition);
        await().atMost(Duration.ofSeconds(5)).untilAsserted(() ->
                http.perform(first.visit(get("/api/runs/" + failed))).andExpect(jsonPath("$.status").value("FAILED")));
        var second = open(SECOND_IP, 3);
        String retry = accept(second, condition);
        assertThat(retry).isNotEqualTo(failed);
        awaitCompleted(second, retry);
        http.perform(second.visit(get("/api/runs/" + failed))).andExpect(status().isNotFound());
    }

    @Test
    void busyWorkerDoesNotChargeSecondVisitors() throws Exception {
        var started = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var running = spec("customer_id");
        when(oracle.runGuest(eq(running), any())).thenAnswer(invocation -> {
            started.countDown();
            if (!release.await(6, TimeUnit.SECONDS)) throw new IllegalStateException("Test timeout");
            return RESULT;
        });
        var first = open(FIRST_IP, 3);
        String id = accept(first, running);
        var other = open(SECOND_IP, 3);
        var next = spec("amount");
        try {
            assertThat(started.await(3, TimeUnit.SECONDS)).isTrue();
            http.perform(submit(other, next)).andExpect(status().isConflict())
                    .andExpect(jsonPath("$.message").isNotEmpty());
            open(SECOND_IP, 3);
        } finally {
            release.countDown();
        }
        awaitCompleted(first, id);
        awaitCompleted(other, accept(other, next));
    }
}
