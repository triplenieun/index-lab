package lab;

import com.fasterxml.jackson.databind.ObjectMapper;
import lab.Models.*;
import lab.oracle.OracleEngine;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.support.ResourcePropertySource;
import org.springframework.http.MediaType;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.nio.file.Path;
import java.time.Duration;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.*;
import static org.awaitility.Awaitility.await;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = {
        "lab.github.client-id=test-client", "lab.github.client-secret=test-secret",
        "lab.github.admin-id=42", "lab.oci.database-id="
})
@AutoConfigureMockMvc
class LabApiTest {
    @TempDir static Path data;
    @DynamicPropertySource
    static void storage(DynamicPropertyRegistry registry) {
        registry.add("lab.db-path", () -> data.resolve("test.sqlite").toString());
    }

    @MockitoBean OracleEngine oracle;
    @Autowired MockMvc http;
    @Autowired RunStore store;
    @Autowired ObjectMapper json;
    @Autowired SecurityConfiguration security;

    private final Spec spec = new Spec("customer", 100000, "uniform", "SELECT", "customer",
            "NONE", "common", 5, List.of(List.of("customer_id")));

    @Test
    void anonymousUsersCanOnlyPreviewAndReadPublicResults() throws Exception {
        http.perform(get("/api/health")).andExpect(status().isOk());
        http.perform(get("/api/probe")).andExpect(status().isUnauthorized());
        when(oracle.preview(spec)).thenReturn(new Preview("SELECT", List.of(), "기대 결과"));
        http.perform(post("/api/preview").contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(spec)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.sql").value("SELECT"));
        http.perform(post("/api/runs").with(csrf()).contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsBytes(spec))).andExpect(status().isUnauthorized());
        http.perform(post("/api/runs").with(user("owner").roles("ADMIN"))
                .contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(spec)))
                .andExpect(status().isForbidden());
        http.perform(put("/api/runs/secret/visibility").with(csrf())
                .contentType(MediaType.APPLICATION_JSON).content("{\"published\":true}"))
                .andExpect(status().isUnauthorized());
        http.perform(post("/api/runs/secret/cancel").with(csrf())).andExpect(status().isUnauthorized());
        verify(oracle, never()).run(any(), any());
    }

    @Test
    void failedRunsArePrivateAndTheNextRunCanStart() throws Exception {
        when(oracle.run(eq(spec), any())).thenThrow(new IllegalStateException("DB 연결 실패"));
        var owner = user("owner").roles("ADMIN");
        for (int attempt = 0; attempt < 2; attempt++) {
            var accepted = http.perform(post("/api/runs").with(owner).with(csrf())
                            .contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(spec)))
                    .andExpect(status().isAccepted()).andReturn();
            String id = json.readTree(accepted.getResponse().getContentAsByteArray()).get("id").asText();
            await().atMost(Duration.ofSeconds(5)).until(() ->
                    store.detail(id, true).orElseThrow().summary().status() == RunStore.Status.FAILED);
            http.perform(get("/api/runs/" + id)).andExpect(status().isNotFound());
            http.perform(put("/api/runs/" + id + "/visibility").with(owner).with(csrf())
                    .contentType(MediaType.APPLICATION_JSON).content("{\"published\":true}"))
                    .andExpect(status().isConflict());
        }
    }

    @Test
    void githubIdentityUsesNumericIdAndProxyPrefix() throws Exception {
        assertThatThrownBy(() -> security.verifyOwner(44)).isInstanceOf(OAuth2AuthenticationException.class);
        assertThat(security.verifyOwner(42).getName()).isEqualTo("42");
        http.perform(get("/index-lab/oauth2/authorization/github").contextPath("/index-lab")
                        .header("X-Forwarded-Proto", "https").header("X-Forwarded-Host", "lab.example"))
                .andExpect(status().is3xxRedirection())
                .andExpect(header().string("Location", org.hamcrest.Matchers.containsString(
                        "https://lab.example/index-lab/login/oauth2/code/github")));
    }

    @Test
    void githubLoginRequiresAnExplicitPositiveOwnerId() throws Exception {
        var defaults = new MockEnvironment();
        defaults.getPropertySources().addLast(new ResourcePropertySource("classpath:application.properties"));
        assertThat(defaults.getRequiredProperty("lab.github.admin-id")).isEmpty();
        for (String invalid : List.of("", " ", "0", "-1", "01", "example-user")) {
            var config = new SecurityConfiguration("test-client", "test-secret", invalid);
            assertThat(config.loginEnabled()).isFalse();
            assertThatThrownBy(() -> config.verifyOwner(0)).isInstanceOf(OAuth2AuthenticationException.class);
        }
        var disabled = new SecurityConfiguration("", "", "42");
        assertThat(disabled.loginEnabled()).isFalse();
        assertThatThrownBy(() -> disabled.verifyOwner(42)).isInstanceOf(OAuth2AuthenticationException.class);
    }

    @Test
    void completedRunStaysPrivateUntilPublishedThenCanBeRevoked() throws Exception {
        var preview = new Preview("SELECT", List.of(), "기대 결과");
        var variant = new Variant(List.of(), Map.of("wallMs", 1d), List.of(1d), List.of(), "", List.of());
        when(oracle.run(eq(spec), any())).thenReturn(new Benchmark(preview, List.of(variant), List.of()));
        var owner = user("owner").roles("ADMIN");
        var session = http.perform(get("/api/session").with(owner)).andExpect(status().isOk())
                .andExpect(jsonPath("$.admin").value(true)).andReturn();
        var token = json.readTree(session.getResponse().getContentAsByteArray());
        var accepted = http.perform(post("/api/runs").with(owner)
                        .session((MockHttpSession) session.getRequest().getSession())
                        .header(token.get("csrfHeader").asText(), token.get("csrf").asText())
                        .contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(spec)))
                .andExpect(status().isAccepted()).andReturn();
        String id = json.readTree(accepted.getResponse().getContentAsByteArray()).get("id").asText();
        String uri = "/api/runs/" + id;
        await().atMost(Duration.ofSeconds(5)).until(() ->
                store.detail(id, true).orElseThrow().summary().status() == RunStore.Status.COMPLETED);
        http.perform(get(uri)).andExpect(status().isNotFound());
        http.perform(put(uri + "/visibility").with(owner).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON).content("{\"published\":true}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.published").value(true));
        http.perform(get(uri)).andExpect(status().isOk()).andExpect(jsonPath("$.id").value(id))
                .andExpect(jsonPath("$.result.variants[0].metrics.wallMs").value(1))
                .andExpect(jsonPath("$.cpu").isEmpty());
        http.perform(put(uri + "/visibility").with(owner).with(csrf())
                .contentType(MediaType.APPLICATION_JSON).content("{\"published\":false}")).andExpect(status().isOk());
        http.perform(get(uri)).andExpect(status().isNotFound());
        http.perform(get("/api/runs")).andExpect(jsonPath("$").isEmpty());
    }

    @Test
    void concurrentRunsAreRejectedAndCancellationStopsTheWorker() throws Exception {
        CountDownLatch entered = new CountDownLatch(1);
        CountDownLatch cancelled = new CountDownLatch(1);
        when(oracle.run(eq(spec), any())).thenAnswer(call -> {
            entered.countDown();
            cancelled.await(5, TimeUnit.SECONDS);
            return null;
        });
        doAnswer(call -> { cancelled.countDown(); return null; }).when(oracle).cancel();
        var owner = user("owner").roles("ADMIN");
        var accepted = http.perform(post("/api/runs").with(owner).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(spec)))
                .andExpect(status().isAccepted()).andReturn();
        String id = json.readTree(accepted.getResponse().getContentAsByteArray()).get("id").asText();
        assertThat(entered.await(3, TimeUnit.SECONDS)).isTrue();
        http.perform(post("/api/runs").with(owner).with(csrf())
                        .contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(spec)))
                .andExpect(status().isConflict());
        http.perform(post("/api/runs/" + id + "/cancel").with(owner).with(csrf()))
                .andExpect(status().isNoContent());
        await().atMost(Duration.ofSeconds(5)).until(() ->
                store.detail(id, true).orElseThrow().summary().status() == RunStore.Status.CANCELLED);
        assertThat(store.publish(id, true)).isFalse();
    }

    @Test
    void restartFailsInterruptedRunsAndCpuSamplesCanArriveLater() throws Exception {
        String path = data.resolve("restart.sqlite").toString();
        var first = new RunStore(path, json);
        first.create("done", spec);
        first.progress("done", 95, "측정");
        first.complete("done", new Benchmark(null, List.of(), List.of()), true);
        first.create("busy", spec);
        first.progress("busy", 23, "준비");
        var observer = new RunStore(path, json, false);
        assertThatThrownBy(() -> observer.create("overlap", spec))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class);
        assertThat(first.detail("busy", true).orElseThrow().summary().status()).isEqualTo(RunStore.Status.RUNNING);
        var restarted = new RunStore(path, json);
        assertThat(restarted.detail("busy", true).orElseThrow().summary().status()).isEqualTo(RunStore.Status.FAILED);
        var monitoring = spy(new DatabaseCpu(restarted, "test", "ocid1.autonomousdatabase.oc1.test", "ap-tokyo-1"));
        doReturn(List.of()).when(monitoring).query(any(), any());
        monitoring.refresh();
        assertThat(restarted.pending()).hasSize(1);
        var window = restarted.pending().getFirst();
        var previous = window.start().truncatedTo(ChronoUnit.MINUTES);
        doReturn(List.of(new RunStore.CpuPoint(previous, 10))).when(monitoring).query(any(), any());
        monitoring.refresh();
        assertThat(restarted.pending()).hasSize(1);
        var minute = window.end().minusNanos(1).truncatedTo(ChronoUnit.MINUTES).plusSeconds(60);
        var points = List.of(new RunStore.CpuPoint(minute, 27.5));
        doReturn(points).when(monitoring).query(any(), any());
        monitoring.refresh();
        assertThat(restarted.pending()).isEmpty();
        assertThat(restarted.detail("done", true).orElseThrow().cpu()).isEqualTo(points);
    }
}
