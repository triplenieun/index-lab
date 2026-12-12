-- Run once as ADMIN in SQLcl or SQL*Plus against the intended Autonomous DB.
-- Re-running fails at CREATE USER rather than changing an existing account.
SET ECHO OFF
SET VERIFY OFF
WHENEVER SQLERROR EXIT FAILURE ROLLBACK
ACCEPT lab_secret CHAR PROMPT 'New INDEX_LAB password (avoid double quotes and ampersands): ' HIDE
CREATE USER INDEX_LAB IDENTIFIED BY "&lab_secret"
    DEFAULT TABLESPACE DATA QUOTA 8G ON DATA;
UNDEFINE lab_secret
GRANT CREATE SESSION, CREATE TABLE TO INDEX_LAB;

-- The app probes for optional diagnostics before collecting them.
-- If the ADB service does not expose V$SQL, V$SQL_PLAN_STATISTICS_ALL,
-- V$SQL_PLAN, V$SESSION, V$MYSTAT, V$STATNAME, DBA_TABLESPACE_USAGE_METRICS
-- and DBA_TABLESPACES, an administrator can opt into the broader read-only
-- catalog role after reviewing dictionary visibility in this database.
-- GRANT SELECT_CATALOG_ROLE TO INDEX_LAB;
SET VERIFY ON
WHENEVER SQLERROR CONTINUE
