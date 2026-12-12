package lab.oracle;

import lab.Models.Progress;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.concurrent.CancellationException;
import java.util.concurrent.atomic.AtomicReference;

/** Every interruptible command in a job uses the same session. A probe gets its own session. */
final class LabSession {
    private final Connection connection;
    private final Progress progress;
    final LabTables tables;
    private final AtomicReference<Statement> active = new AtomicReference<>();

    LabSession(Connection connection, Progress progress, LabTables tables) {
        this.connection = connection;
        this.progress = progress;
        this.tables = tables;
    }

    interface ReadRows<T> {
        T read(ResultSet rows) throws SQLException;
    }

    interface Execute<T> {
        T run(PreparedStatement statement) throws SQLException;
    }

    void cancel() {
        Statement current = active.get();
        if (current != null) {
            try {
                current.cancel();
            } catch (SQLException ignored) {
                // The statement may already have closed. The next checkpoint still stops the job.
            }
        }
    }

    void check() {
        if (progress != null && progress.cancelled()) {
            throw new CancellationException("실험을 취소했습니다.");
        }
    }

    void report(int percent, String stage) {
        check();
        progress.report(percent, stage);
    }

    <T> T withStatement(String sql, Execute<T> task, Object... args) throws SQLException {
        try (var statement = connection.prepareStatement(tables.render(sql))) {
            statement.setQueryTimeout(600);
            for (int i = 0; i < args.length; i++) {
                statement.setObject(i + 1, args[i]);
            }
            active.set(statement);
            try {
                check();
                return task.run(statement);
            } finally {
                active.compareAndSet(statement, null);
            }
        }
    }

    <T> T query(String sql, ReadRows<T> callback, Object... args) throws SQLException {
        return withStatement(sql, statement -> {
            try (var rows = statement.executeQuery()) {
                return callback.read(rows);
            }
        }, args);
    }

    Long number(String sql, Object... args) throws SQLException {
        return query(sql, rs -> {
            if (!rs.next()) return null;
            long result = rs.getLong(1);
            return rs.wasNull() ? null : result;
        }, args);
    }

    void execute(String sql, Object... args) throws SQLException {
        withStatement(sql, PreparedStatement::execute, args);
    }

    void commit() throws SQLException {
        connection.commit();
    }

    void rollback() throws SQLException {
        connection.rollback();
    }
}
