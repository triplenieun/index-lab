package lab;

import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.oauth2.client.CommonOAuth2Provider;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.oauth2.client.registration.InMemoryClientRegistrationRepository;
import org.springframework.security.oauth2.client.userinfo.DefaultOAuth2UserService;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.user.DefaultOAuth2User;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.logout.HttpStatusReturningLogoutSuccessHandler;

import java.io.IOException;
import java.util.List;
import java.util.Map;

@Configuration
class SecurityConfiguration {
    private final String clientId;
    private final String secret;
    private final String adminId;

    SecurityConfiguration(@Value("${lab.github.client-id}") String clientId,
                          @Value("${lab.github.client-secret}") String secret,
                          @Value("${lab.github.admin-id}") String adminId) {
        this.clientId = clientId;
        this.secret = secret;
        this.adminId = adminId;
    }

    boolean loginEnabled() {
        return !clientId.isBlank() && !secret.isBlank() && adminId.matches("[1-9][0-9]*");
    }

    static boolean admin(Authentication user) {
        return user != null && user.isAuthenticated()
                && user.getAuthorities().contains(new SimpleGrantedAuthority("ROLE_ADMIN"));
    }

    DefaultOAuth2User verifyOwner(Object id) {
        if (!loginEnabled() || !(id instanceof Number) || !adminId.equals(id.toString())) {
            throw new OAuth2AuthenticationException("unauthorized_github_account");
        }
        return new DefaultOAuth2User(List.of(new SimpleGrantedAuthority("ROLE_ADMIN")), Map.of("id", id), "id");
    }

    @Bean
    SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
        http.authorizeHttpRequests(rules -> rules
                        .requestMatchers(HttpMethod.GET, "/api/health", "/api/session", "/api/runs", "/api/runs/*").permitAll()
                        .requestMatchers(HttpMethod.POST, "/api/preview", "/api/guest-runs").permitAll()
                        .requestMatchers("/oauth2/**", "/login/**", "/error").permitAll()
                        .anyRequest().hasRole("ADMIN"))
                .csrf(csrf -> csrf.ignoringRequestMatchers("/api/preview"))
                .requestCache(cache -> cache.disable())
                .exceptionHandling(errors -> errors
                        .authenticationEntryPoint((req, res, e) -> reject(res, 401, "관리자 로그인이 필요합니다."))
                        .accessDeniedHandler((req, res, e) -> reject(res, 403, "접근 권한 또는 인증 토큰을 확인해 주세요.")))
                .logout(logout -> logout.logoutUrl("/logout")
                        .logoutSuccessHandler(new HttpStatusReturningLogoutSuccessHandler(HttpStatus.NO_CONTENT)));

        if (loginEnabled()) {
            var github = CommonOAuth2Provider.GITHUB.getBuilder("github")
                    .clientId(clientId).clientSecret(secret).scope("read:user").build();
            var profile = new DefaultOAuth2UserService();
            http.oauth2Login(login -> login
                    .clientRegistrationRepository(new InMemoryClientRegistrationRepository(github))
                    .userInfoEndpoint(info -> info.userService(request ->
                            verifyOwner(profile.loadUser(request).getAttribute("id"))))
                    .successHandler((req, res, auth) -> res.sendRedirect(req.getContextPath() + "/#/lab"))
                    .failureHandler((req, res, error) -> res.sendRedirect(req.getContextPath() + "/?login=denied#/lab")));
        }
        return http.build();
    }

    private static void reject(HttpServletResponse response, int status, String message) throws IOException {
        response.setStatus(status);
        response.setContentType("application/json;charset=UTF-8");
        response.getWriter().write("{\"message\":\"" + message + "\"}");
    }
}
