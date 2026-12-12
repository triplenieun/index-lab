package lab;

import jakarta.servlet.http.HttpServletRequest;
import lab.Models.Preview;
import lab.Models.Probe;
import lab.Models.Spec;
import lab.RunStore.Detail;
import lab.RunStore.Summary;
import lab.oracle.OracleEngine;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.security.core.Authentication;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api")
class LabApi {
    record SessionInfo(boolean admin, boolean loginEnabled, String csrf, String csrfHeader,
                       int guestLimit, int guestRemaining) {}
    record Visibility(Boolean published) {}

    private final SecurityConfiguration security;
    private final OracleEngine oracle;
    private final RunStore store;
    private final RunCoordinator coordinator;
    private final DatabaseCpu cpu;

    LabApi(SecurityConfiguration security, OracleEngine oracle, RunStore store,
           RunCoordinator coordinator, DatabaseCpu cpu) {
        this.security = security;
        this.oracle = oracle;
        this.store = store;
        this.coordinator = coordinator;
        this.cpu = cpu;
    }

    @GetMapping("/health")
    Map<String, String> health() {
        return Map.of("status", "UP");
    }

    @GetMapping("/session")
    SessionInfo session(Authentication user, CsrfToken csrf, HttpServletRequest request) {
        return new SessionInfo(SecurityConfiguration.admin(user), security.loginEnabled(),
                csrf.getToken(), csrf.getHeaderName(), GuestAccess.LIMIT,
                store.remaining(request.getRemoteAddr()));
    }

    @PostMapping("/preview")
    Preview preview(@RequestBody Spec spec, @RequestParam(defaultValue = "false") boolean guest) {
        if (!guest) return oracle.preview(spec);
        GuestAccess.validate(spec);
        return oracle.previewGuest(spec);
    }

    @PostMapping("/guest-runs")
    ResponseEntity<GuestAccess.Admission> startGuest(@RequestBody Spec spec, HttpServletRequest request) {
        var session = request.getSession();
        var admission = coordinator.startGuest(spec, request.getRemoteAddr());
        GuestAccess.remember(session, admission.id());
        return ResponseEntity.status(admission.reused() ? HttpStatus.OK : HttpStatus.ACCEPTED).body(admission);
    }

    @GetMapping("/runs")
    List<Summary> list(Authentication user, HttpServletRequest request) {
        return store.list(SecurityConfiguration.admin(user), GuestAccess.grants(request.getSession(false)));
    }

    @GetMapping("/runs/{id}")
    Detail detail(@PathVariable String id, Authentication user, HttpServletRequest request) {
        return store.detail(id, SecurityConfiguration.admin(user), GuestAccess.grants(request.getSession(false))).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "실험 결과를 찾을 수 없습니다."));
    }

    @PostMapping("/runs")
    @ResponseStatus(HttpStatus.ACCEPTED)
    Map<String, String> start(@RequestBody Spec spec) {
        return Map.of("id", coordinator.start(spec));
    }

    @PostMapping("/runs/{id}/cancel")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void cancel(@PathVariable String id) {
        coordinator.cancel(id);
    }

    @PutMapping("/runs/{id}/visibility")
    Detail publish(@PathVariable String id, @RequestBody Visibility visibility, Authentication user,
                   HttpServletRequest request) {
        if (visibility.published() == null) throw new IllegalArgumentException("공개 여부를 선택해 주세요.");
        if (!store.publish(id, visibility.published())) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "완료된 실험만 공개할 수 있습니다.");
        }
        return detail(id, user, request);
    }

    @GetMapping("/probe")
    Probe probe() {
        Probe probe = oracle.probe();
        var capabilities = new LinkedHashMap<>(probe.capabilities());
        capabilities.put("ociMonitoring", cpu.probe());
        return new Probe(probe.connected(), capabilities, probe.message());
    }

    @ExceptionHandler(ResponseStatusException.class)
    ResponseEntity<Map<String, String>> status(ResponseStatusException error) {
        return ResponseEntity.status(error.getStatusCode()).headers(error.getHeaders())
                .body(Map.of("message", error.getReason()));
    }

    @ExceptionHandler({IllegalArgumentException.class, HttpMessageNotReadableException.class})
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    Map<String, String> invalid(Exception error) {
        String message = error instanceof IllegalArgumentException ? error.getMessage() : null;
        return Map.of("message", message == null ? "요청 형식과 실험 조건을 확인해 주세요." : message);
    }
}
