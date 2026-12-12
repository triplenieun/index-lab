package lab;

import jakarta.servlet.http.HttpSession;
import lab.Models.Spec;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.util.WebUtils;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;

/** Sessions grant read access. Network identity is only used to meter Oracle work. */
final class GuestAccess {
    static final int LIMIT = 3;
    static final long WINDOW = Duration.ofHours(1).toMillis();
    static final long REUSE = Duration.ofHours(24).toMillis();
    private static final String GRANTS = GuestAccess.class.getName() + ".ids";

    private GuestAccess() {}
    record Admission(String id, boolean reused) {}

    static void validate(Spec spec) {
        if (spec == null || spec.size() != 100_000 || !"SELECT".equals(spec.operation())
                || spec.repetitions() != 5 || "write".equals(spec.scenario())) {
            throw new IllegalArgumentException("방문자는 10만 건의 SELECT 실험을 5회 반복할 수 있습니다.");
        }
    }

    @SuppressWarnings("unchecked")
    static List<String> grants(HttpSession session) {
        if (session == null) return List.of();
        var ids = (List<String>) session.getAttribute(GRANTS);
        return ids == null ? List.of() : ids;
    }

    static void remember(HttpSession session, String id) {
        synchronized (WebUtils.getSessionMutex(session)) {
            var ids = new ArrayList<>(grants(session));
            ids.remove(id);
            ids.add(id);
            if (ids.size() > 64) ids.removeFirst();
            session.setAttribute(GRANTS, List.copyOf(ids));
        }
    }

    static String clientKey(String address, byte[] secret) {
        try {
            var hmac = Mac.getInstance("HmacSHA256");
            hmac.init(new SecretKeySpec(secret, "HmacSHA256"));
            return HexFormat.of().formatHex(hmac.doFinal(address.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("방문자 실행 한도를 확인할 수 없습니다.", e);
        }
    }

    static final class LimitReached extends ResponseStatusException {
        private final long waitSeconds;
        LimitReached(long waitSeconds) {
            super(HttpStatus.TOO_MANY_REQUESTS, "이 IP에서 최근 1시간 동안 새 실험을 " + LIMIT
                    + "회 실행했습니다. 약 " + ((waitSeconds + 59) / 60)
                    + "분 후 다시 시도하세요. 저장된 결과는 계속 볼 수 있습니다.");
            this.waitSeconds = waitSeconds;
        }

        @Override public HttpHeaders getHeaders() {
            var headers = new HttpHeaders();
            headers.set(HttpHeaders.RETRY_AFTER, Long.toString(waitSeconds));
            return headers;
        }
    }
}
