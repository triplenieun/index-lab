package lab;

import jakarta.annotation.PreDestroy;
import lab.Models.Benchmark;
import lab.Models.Progress;
import lab.Models.Spec;
import lab.RunStore.Status;
import lab.oracle.OracleEngine;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import java.util.UUID;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

@Service
class RunCoordinator {
    private static final Logger log = LoggerFactory.getLogger(RunCoordinator.class);
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final OracleEngine oracle;
    private final RunStore store;
    private final DatabaseCpu cpu;
    private Experiment active;

    RunCoordinator(OracleEngine oracle, RunStore store, DatabaseCpu cpu) {
        this.oracle = oracle;
        this.store = store;
        this.cpu = cpu;
    }

    synchronized String start(Spec spec) {
        checkIdle();
        oracle.preview(spec);
        String id = UUID.randomUUID().toString();
        store.create(id, spec);
        submit(id, spec, false);
        return id;
    }

    synchronized GuestAccess.Admission startGuest(Spec spec, String address) {
        GuestAccess.validate(spec);
        oracle.previewGuest(spec);
        var cached = store.cachedGuest(spec);
        if (cached.isPresent()) return new GuestAccess.Admission(cached.get(), true);
        checkIdle();
        String id = UUID.randomUUID().toString();
        store.createGuest(id, spec, address);
        submit(id, spec, true);
        return new GuestAccess.Admission(id, false);
    }

    private void checkIdle() {
        if (active != null || worker.isShutdown()) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "이미 실행 중인 실험이 있습니다. 잠시 후 다시 시도해 주세요.");
        }
    }

    private void submit(String id, Spec spec, boolean guest) {
        active = new Experiment(id, spec, guest);
        worker.execute(active);
    }

    synchronized void cancel(String id) {
        if (active == null || !active.id.equals(id)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "실행 중인 실험이 아닙니다.");
        }
        if (!active.cancelled) {
            active.cancelled = true;
            store.progress(id, 0, "실험 취소 및 정리 중");
            oracle.cancel();
        }
    }

    @PreDestroy
    void stop() throws InterruptedException {
        synchronized (this) {
            worker.shutdown();
            if (active != null) cancel(active.id);
        }
        if (!worker.awaitTermination(10, TimeUnit.SECONDS)) worker.shutdownNow();
    }

    private class Experiment implements Progress, Runnable {
        private final String id;
        private final Spec spec;
        private final boolean guest;
        private volatile boolean cancelled;

        Experiment(String id, Spec spec, boolean guest) {
            this.id = id;
            this.spec = spec;
            this.guest = guest;
        }

        @Override
        public boolean cancelled() {
            return cancelled || Thread.currentThread().isInterrupted();
        }

        @Override
        public void report(int percent, String message) {
            if (cancelled()) throw new CancellationException();
            store.progress(id, percent, message);
        }

        @Override
        public void run() {
            Benchmark result = null;
            String error = null;
            try {
                report(1, "실습 DB 연결 중");
                result = guest ? oracle.runGuest(spec, this) : oracle.run(spec, this);
            } catch (CancellationException e) {
                cancelled = true;
            } catch (IllegalStateException | IllegalArgumentException e) {
                error = e.getMessage();
            } catch (RuntimeException e) {
                log.warn("Run {} failed: {}", id, e.getClass().getSimpleName());
                error = "실험 실행 중 오류가 발생했습니다. DB 연결과 권한을 확인해 주세요.";
            } finally {
                // Completion and cancellation share the lock so a late cancel can never reach the next run.
                synchronized (RunCoordinator.this) {
                    try {
                        if (cancelled()) {
                            store.fail(id, Status.CANCELLED, "실험을 취소했습니다.");
                        } else if (result == null) {
                            store.fail(id, Status.FAILED, error == null ? "실험에 실패했습니다." : error);
                        } else {
                            store.complete(id, result, cpu.configured());
                        }
                    } finally {
                        active = null;
                    }
                }
            }
        }
    }
}
