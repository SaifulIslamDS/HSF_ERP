"""Run the synthetic COM acceptance matrix on a fresh, loopback PostgreSQL server."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import tempfile
import time

BASELINE = "c8d610f7409bb876168d3ab784cba8fbdfdb42e0"
COM_BASELINE = "3cef3df82231f32f3774afaba2b13ad0d0ad3ce8"
SESSION_BASELINE = "b4fb2134834644647e24a3359af0c269e6d0b250"
HOST = "127.0.0.1"
REPO = Path(__file__).resolve().parents[2]
PACKAGE = REPO / "packages/database"
SCHEMA = PACKAGE / "prisma/schema.prisma"
PROPOSAL = REPO / "docs/codex/COM-PROFILE-MIGRATION-PROPOSAL.md"
SESSION_PROPOSAL = REPO / "docs/codex/ERP-SESSION-MIGRATION-PROPOSAL.md"
ENVIRONMENT_PROPOSAL = REPO / "docs/codex/COM-ENVIRONMENT-AND-FLOW-MIGRATION-PROPOSAL.md"
ENROLLMENT_PROPOSAL = REPO / "docs/codex/COM-GOOGLE-ENROLLMENT-PROPOSAL.md"
MIGRATION_HASHES = (
    "8757c4a8c811e0d6f4216ea053e0d87b7a9ed240442de7fed920154c36568a10",
    "fe2c1e6379f5b9f4df664bcb35a9c7a998fdc76e11ce71c0727cd84e38010a60",
    "a44225a1515e7a0b6471c10431d673a60dd00ab969f6ba28c4203b9d04af7e96",
    "bcd5bee21e24cdbcb070044855b604b46e73fbbc5b153c686da8a698f1e74342",
    "fe65cdf45072e312b3250663fde9e105c5c449367ba7459fde1a7b2a29a93250",
)
APP_DATABASE_VARIABLES = {"DATABASE_URL", "DIRECT_URL", "DB_URL", "DIRECT_DATABASE_URL", "SHADOW_DATABASE_URL"}


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def isolated_environment():
    forbidden = []
    for name in os.environ:
        key = name.upper()
        if key in APP_DATABASE_VARIABLES or key.endswith(("_DATABASE_URL", "_DB_URL")) or (
            key.startswith(("POSTGRES_", "POSTGRESQL_", "PRISMA_", "SUPABASE_")) and key.endswith("_URL")
        ):
            forbidden.append(name)
    require(not forbidden, "Remove inherited database variables: " + ", ".join(sorted(forbidden)))
    return {key: value for key, value in os.environ.items() if not key.upper().startswith("PG")}


def sql_literal(value):
    return "'" + str(value).replace("'", "''") + "'"


def synthetic_id(number):
    return f"00000000-0000-4000-8000-{number:012d}"


def u(number):
    return sql_literal(synthetic_id(number))


def mark(message):
    print("PASS " + message, flush=True)


def choose_port():
    with socket.socket() as listener:
        listener.bind((HOST, 0))
        return listener.getsockname()[1]


class DisposablePostgres:
    def __init__(self, root, bin_dir, environment):
        self.root = root
        self.data = root / "cluster"
        self.bin_dir = bin_dir
        self.environment = environment
        self.process = None
        self.port = choose_port()
        label = secrets.token_hex(6)
        self.cluster = f"hsf_com_{label}"
        self.database = f"hsf_com_test_{label}"
        self.restore_database = f"hsf_com_restore_{label}"
        self.bound_databases = {name: f"hsf_com_{name}_{label}" for name in ("alpha", "beta")}
        self.roles = {role: f"{role}_{label}" for role in ("owner", "runtime", "auditor")}
        self.passwords = {role: secrets.token_urlsafe(24) for role in self.roles}

    def program(self, name):
        suffix = ".exe" if os.name == "nt" else ""
        binary = self.bin_dir / (name + suffix)
        require(binary.is_file(), f"Missing PostgreSQL executable: {name}")
        return str(binary)

    def redact(self, text):
        for password in self.passwords.values():
            text = text.replace(password, "[redacted]")
        return text

    def run(self, command, *, input_text=None, extra_env=None, expected_error=None, raw=False):
        process = subprocess.run(
            list(map(str, command)), input=input_text, text=True, encoding="utf-8",
            errors="replace", capture_output=True, timeout=120, cwd=REPO,
            env={**self.environment, **(extra_env or {})},
        )
        if raw:
            return process
        diagnostics = self.redact(process.stderr + process.stdout).strip()
        if expected_error:
            require(
                process.returncode != 0 and re.search(r"\b" + expected_error + r"\b", process.stderr),
                f"Expected PostgreSQL SQLSTATE {expected_error}: {diagnostics}",
            )
        else:
            require(process.returncode == 0, f"{Path(command[0]).name} exited {process.returncode}: {diagnostics}")
        return process.stdout.strip()

    def target(self, database, role):
        require(database in ("postgres", self.database, self.restore_database, *self.bound_databases.values()),
                "Unexpected database")
        require(role in self.roles, "Unexpected database role")
        return [
            f"--host={HOST}", f"--port={self.port}", f"--dbname={database}",
            f"--username={self.roles[role]}",
        ]

    def target_environment(self, role):
        return {"PGPASSWORD": self.passwords[role], "PGCONNECT_TIMEOUT": "3"}

    def guard_sql(self, database, role):
        self.target(database, role)
        # Non-owner roles cannot read data_directory. Their unique marker is checked
        # in the same session, in addition to the owner storage check before the call.
        storage_check = ""
        if role == "owner":
            catalog_path = "translate(current_setting('data_directory'), chr(92), '/')"
            expected_path = sql_literal(self.data.as_posix())
            if os.name == "nt":
                catalog_path = f"lower({catalog_path})"
                expected_path = f"lower({expected_path})"
            storage_check = f"OR {catalog_path} IS DISTINCT FROM {expected_path}"
        return f"""
DO $target$
BEGIN
  IF current_database() IS DISTINCT FROM {sql_literal(database)}
    OR current_user IS DISTINCT FROM {sql_literal(self.roles[role])}
    OR host(inet_server_addr()) IS DISTINCT FROM '{HOST}'
    OR inet_server_port() IS DISTINCT FROM {self.port}
    OR current_setting('cluster_name') IS DISTINCT FROM {sql_literal(self.cluster)}
    {storage_check}
  THEN
    RAISE EXCEPTION 'Disposable PostgreSQL target mismatch' USING ERRCODE = 'HSF01';
  END IF;
END
$target$;
"""

    def sql(self, script, *, database=None, role="owner", expected_error=None, guarded=True, raw=False, atomic=False):
        database = database or self.database
        flags = ["--single-transaction"] if atomic else []
        if guarded:
            if role != "owner":
                self.sql("SELECT 1;", database=database)
            script = self.guard_sql(database, role) + script
        return self.run(
            [self.program("psql"), "-X", "-w", "-A", "-t", "-q",
             "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose",
             *self.target(database, role), *flags, "--file=-"],
            input_text=script, extra_env=self.target_environment(role), expected_error=expected_error, raw=raw,
        )

    def initialize(self):
        require(not self.data.exists(), "The acceptance cluster must be new")
        require(self.data.parent.resolve() == self.root, "Cluster path escaped temporary storage")
        password_file = self.root / "initdb-password"
        with password_file.open("x", encoding="ascii") as handle:
            handle.write(self.passwords["owner"] + "\n")
        try:
            self.run([
                self.program("initdb"), "-D", self.data,
                "--username=" + self.roles["owner"], "--pwfile=" + str(password_file),
                "--auth=scram-sha-256", "--encoding=UTF8", "--locale=C", "--no-instructions",
            ])
        finally:
            password_file.unlink(missing_ok=True)
        (self.data / "pg_hba.conf").write_text(
            "host all all 127.0.0.1/32 scram-sha-256\n", encoding="ascii",
        )
        with (self.data / "postgresql.conf").open("a", encoding="ascii") as config:
            config.write(
                f"\nlisten_addresses='{HOST}'\nport={self.port}\n"
                f"cluster_name='{self.cluster}'\ntimezone='Asia/Dhaka'\n"
                "unix_socket_directories=''\nssl=off\nlogging_collector=off\nlog_statement='none'\n"
            )

    def start(self):
        require(self.process is None, "The disposable server is already running")
        flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        with (self.root / "postgres.log").open("ab") as log:
            self.process = subprocess.Popen(
                [self.program("postgres"), "-D", str(self.data)],
                env=self.environment, stdout=log, stderr=log, creationflags=flags,
            )
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            if self.process.poll() is not None:
                break
            status = self.sql("SELECT 1;", database="postgres", raw=True)
            if status.returncode == 0:
                return
            time.sleep(0.1)
        notes = (self.root / "postgres.log").read_text(encoding="utf-8", errors="replace")
        raise RuntimeError("Disposable server did not become ready: " + self.redact(notes[-6000:]))

    def stop(self):
        process = self.process
        if process is None:
            return
        try:
            if process.poll() is None:
                require(self.data.resolve() == self.data and self.data.parent == self.root, "Cluster storage mismatch")
                marker = (self.data / "postmaster.pid").read_text(encoding="ascii").splitlines()[0]
                require(marker == str(process.pid), "Cluster PID does not match the launched process")
                self.run([self.program("pg_ctl"), "stop", "-D", self.data, "-m", "fast", "-w", "-t", "20"])
                process.wait(timeout=20)
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
            self.process = None

    def prepare_sql(self):
        prisma = PACKAGE / "node_modules/prisma/build/index.js"
        require(prisma.is_file(), "Install the frozen workspace dependencies before running the suite")
        for relative in ("apps/api/dist/app.module.js", "packages/database/dist/com-profile-access.js"):
            require((REPO / relative).is_file(), "Build the workspace before running the suite")
        self.prisma = ["node", prisma, "migrate", "diff", "--config", PACKAGE / "prisma.config.ts"]
        baseline = self.root / "baseline.prisma"
        com_schema = self.root / "com.prisma"
        self.session_schema = self.root / "accepted-session.prisma"
        bootstrap = self.root / "bootstrap.sql"
        delta = self.root / "delta.sql"
        session = self.root / "session.sql"
        environment = self.root / "environment.sql"
        enrollment = self.root / "enrollment.sql"
        baseline.write_text(self.run(["git", "show", f"{BASELINE}:packages/database/prisma/schema.prisma"]) + "\n",
                            encoding="utf-8")
        com_schema.write_text(self.run(["git", "show", f"{COM_BASELINE}:packages/database/prisma/schema.prisma"]) + "\n",
                              encoding="utf-8")
        self.session_schema.write_text(
            self.run(["git", "show", f"{SESSION_BASELINE}:packages/database/prisma/schema.prisma"]) + "\n",
            encoding="utf-8",
        )
        fake_env = {
            "DATABASE_URL": "postgresql://placeholder:placeholder@127.0.0.1:1/placeholder",
            "CHECKPOINT_DISABLE": "1",
        }
        bootstrap_sql = self.run(
            [*self.prisma, "--from-empty", "--to-schema", baseline, "--script"], extra_env=fake_env,
        )
        bootstrap.write_text(bootstrap_sql + "\n", encoding="utf-8")
        for initial, final, proposal, output in (
            (baseline, com_schema, PROPOSAL, delta),
            (com_schema, self.session_schema, SESSION_PROPOSAL, session),
            (self.session_schema, SCHEMA, ENVIRONMENT_PROPOSAL, environment),
        ):
            expected = self.run(
                [*self.prisma, "--from-schema", initial, "--to-schema", final, "--script"], extra_env=fake_env,
            )
            fences = re.findall(r"(?ms)^```sql\n(.*?)^```\s*$", proposal.read_text(encoding="utf-8"))
            require(len(fences) == 1 and expected in fences[0], f"{proposal.name} differs from the Prisma DDL delta")
            output.write_text(fences[0], encoding="utf-8")
        fences = re.findall(r"(?ms)^```sql\n(.*?)^```\s*$", ENROLLMENT_PROPOSAL.read_text(encoding="utf-8"))
        require(len(fences) == 1, "Expected one reviewed enrollment SQL fence")
        enrollment.write_text(fences[0], encoding="utf-8")
        scripts = (bootstrap, delta, session, environment, enrollment)
        for script, expected in zip(scripts, MIGRATION_HASHES, strict=True):
            actual = hashlib.sha256(script.read_text(encoding="utf-8").encode("utf-8")).hexdigest()
            require(actual == expected, f"Unexpected offline SQL hash: {script.name} {actual}")
            print(f"PREPARED {script.name} SHA256 {actual} (UTF-8 LF SQL)", flush=True)
        return scripts

    def apply_delta(self, source, database=None):
        script = source.read_text(encoding="utf-8")
        digest = hashlib.sha256(script.encode("utf-8")).hexdigest()
        print(f"MIGRATION {source.name} SHA256 {digest} (UTF-8 LF SQL)", flush=True)
        self.sql(script, database=database)

    def verify_catalog(self):
        self.sql("SELECT 1;")
        owner_url = f"postgresql://{self.roles['owner']}:{self.passwords['owner']}@{HOST}:{self.port}/{self.database}?schema=public"
        self.run(
            [*self.prisma, "--from-config-datasource", "--to-schema", self.session_schema, "--exit-code"],
            extra_env={"DATABASE_URL": owner_url, "CHECKPOINT_DISABLE": "1"},
        )

    def create_roles(self):
        self.sql("\n".join(
            f"CREATE ROLE {self.roles[role]} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT "
            f"PASSWORD {sql_literal(self.passwords[role])};" for role in ("runtime", "auditor")
        ))

    def apply_privileges(self, delta, database=None, runtime_role="runtime", audit_role="auditor"):
        template = delta.split("-- GRANT SELECT (id, issuer", 1)[1].split("-- Use separate", 1)[0]
        template = "GRANT SELECT (id, issuer" + "\n".join(
            line.removeprefix("-- ") for line in template.splitlines() if line
        )
        database = database or self.database
        runtime, auditor = self.roles[runtime_role], self.roles[audit_role]
        self.sql(f"""
REVOKE CONNECT, TEMP ON DATABASE {database} FROM PUBLIC;
GRANT CONNECT ON DATABASE {database} TO {runtime}, {auditor};
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO {runtime}, {auditor};
GRANT SELECT ON com_profile_audits TO {auditor};
""" + template.replace("com_test_runtime", runtime) + "\n", database=database)

    def run_http(self, mode="com"):
        self.sql("SELECT 1;")
        configuration = {
            "cluster": self.cluster, "root": str(self.data), "db": self.database,
            "port": self.port, "users": self.roles, "passwords": self.passwords, "mode": mode,
        }
        result = self.run(
            ["node", Path(__file__).with_name("com-profile-postgres-http.mjs")],
            input_text=json.dumps(configuration), extra_env={"NODE_ENV": "test"}, raw=True,
        )
        print(self.redact(result.stdout).strip(), flush=True)
        require(result.returncode == 0, self.redact(result.stderr).strip() or f"HTTP {mode} runner exited {result.returncode}")

    def verify_recovery(self):
        def contents(database):
            return self.sql("""SELECT (SELECT count(*) FROM external_identities WHERE revoked_at IS NOT NULL),
              (SELECT count(*) FROM com_profile_grants WHERE status='ACTIVE' AND revoked_at IS NULL),
              (SELECT count(*) FROM com_profile_releases WHERE state='DISABLED'),
              (SELECT count(*) FROM com_profile_audits),
              (SELECT md5(coalesce(string_agg(to_jsonb(audit)::text, ',' ORDER BY id),''))
                FROM com_profile_audits AS audit);
              """, database=database)
        before = contents(self.database)
        require(before.startswith("1|1|1|"), "Unexpected durable fixture state")
        self.stop()
        self.start()
        require(before == contents(self.database), "Durable fixture changed after restart")
        mark("restart preserves revoked identity, active grant, disabled release and exact audit set")

        self.sql("SELECT 1;")
        dump = self.root / "acceptance-backup.dump"
        restore_sql = self.root / "acceptance-restore.sql"
        self.run(
            [self.program("pg_dump"), "-w", "--format=custom", "--file", dump,
             *self.target(self.database, "owner")], extra_env=self.target_environment("owner"),
        )
        self.run([self.program("pg_restore"), "--exit-on-error", "--file", restore_sql, dump])
        self.sql(f"CREATE DATABASE {self.restore_database};", database="postgres")
        self.sql(f"REVOKE CONNECT, TEMP ON DATABASE {self.restore_database} FROM PUBLIC;",
                 database=self.restore_database)
        self.sql(restore_sql.read_text(encoding="utf-8"), database=self.restore_database, atomic=True)
        require(before == contents(self.restore_database), "Restored fixture differs from the backup")
        self.sql("TRUNCATE com_profile_audits;", database=self.restore_database, expected_error="P0001")
        mark("custom backup and restore preserve data, audit and append-only trigger in a sibling disposable database")

        self.sql(f"REVOKE CONNECT ON DATABASE {self.database} FROM {self.roles['runtime']};")
        denied = self.sql("SELECT 1;", role="runtime", guarded=False, raw=True)
        require(
            denied.returncode != 0 and "does not have CONNECT privilege" in denied.stderr,
            "Runtime reconnected after database CONNECT was revoked",
        )
        mark("runtime connection revoked after disablement")

    def verify_session_recovery(self):
        runtime = self.roles["runtime"]
        kind = "https://synthetic-i3c.invalid/auth/v1"
        subject = "synthetic-session-reader"
        recovered, later = u(9101), u(9102)
        session_filter = f"issuer={sql_literal(kind)} AND provider_session_id IN ({recovered},{later})"
        def issue(provider_id, flow):
            return f"""SELECT hsf_issue_erp_session({flow},'{kind}','{subject}',{provider_id},{u(1)},{flow},
                floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint);"""
        def active(provider_id):
            return f"SELECT hsf_erp_session_active('{kind}','{subject}',{provider_id},{u(1)});"
        def fingerprint():
            return self.sql(f"SELECT md5(string_agg(to_jsonb(s)::text, ',' ORDER BY id)) FROM erp_sessions s WHERE {session_filter};")

        self.sql("UPDATE com_profile_releases SET state='DISABLED';")
        self.sql(f"REVOKE CONNECT ON DATABASE {self.database} FROM {runtime};")
        require(self.sql(issue(recovered, u(9201))) == "t", "Could not stage pre-backup session")
        self.sql("SELECT 1;")
        dump = self.root / "session-backup.dump"
        restore_sql = self.root / "session-restore.sql"
        self.run([self.program("pg_dump"), "-w", "--format=custom", "--file", dump,
                  *self.target(self.database, "owner")], extra_env=self.target_environment("owner"))
        require(self.sql(issue(later, u(9202))) == "t", "Could not stage post-backup session")
        require(self.sql(f"SELECT hsf_revoke_erp_session('{kind}','{subject}',{recovered});") == "t",
                "Could not revoke pre-backup session")
        before = fingerprint()
        self.stop()
        self.start()
        require(fingerprint() == before and self.sql(active(recovered)) == "f" and self.sql(active(later)) == "t",
                "Session or revocation changed across restart")
        require(self.sql(issue(recovered, u(9203))) == "f", "Restart dropped provider-session replay marker")
        mark("SESSION restart preserves session state, committed revocation and replay marker")

        self.run([self.program("pg_restore"), "--exit-on-error", "--file", restore_sql, dump])
        self.sql("SELECT 1;", database=self.restore_database)
        self.sql(f"DROP DATABASE {self.restore_database};", database="postgres")
        self.sql(f"CREATE DATABASE {self.restore_database};", database="postgres")
        self.sql(f"REVOKE CONNECT, TEMP ON DATABASE {self.restore_database} FROM PUBLIC;",
                 database=self.restore_database)
        self.sql(restore_sql.read_text(encoding="utf-8"), database=self.restore_database, atomic=True)
        require(self.sql(active(recovered), database=self.restore_database) == "t" and
                self.sql(active(later), database=self.restore_database) == "f", "Backup did not demonstrate rewind")
        require(self.sql("SELECT state FROM com_profile_releases;", database=self.restore_database) == "DISABLED",
                "Restored release is not disabled")
        denied = self.sql("SELECT 1;", database=self.restore_database, role="runtime", guarded=False, raw=True)
        require(denied.returncode != 0 and "does not have CONNECT privilege" in denied.stderr,
                "Runtime could connect to the restored database")
        mark("SESSION older restore loses later revocation and issuance but stays disabled and denies runtime CONNECT")

        require(self.sql(f"SELECT hsf_revoke_erp_session('{kind}','{subject}',{recovered});",
                         database=self.restore_database) == "t", "Could not invalidate restored session")
        require(self.sql(issue(recovered, u(9204)), database=self.restore_database) == "f" and
                self.sql(active(recovered), database=self.restore_database) == "f" and
                self.sql(active(later), database=self.restore_database) == "f", "Recovery did not fail closed")
        mark("SESSION invalidated restored session stays denied and retains its replay marker")


def verify_identity_truncate(cluster):
    dependencies = cluster.sql("""
WITH RECURSIVE related(relid) AS (
  SELECT 'public.external_identities'::regclass::oid
  UNION
  SELECT fk.conrelid
    FROM pg_constraint fk JOIN related ON fk.confrelid = related.relid
   WHERE fk.contype = 'f'
)
SELECT format('%I.%I', ns.nspname, rel.relname), fk.conname
  FROM related JOIN pg_class rel ON rel.oid = related.relid
  JOIN pg_namespace ns ON ns.oid = rel.relnamespace
  JOIN pg_constraint fk ON fk.conrelid = related.relid AND fk.contype = 'f'
  JOIN related target ON fk.confrelid = target.relid
 ORDER BY 1, 2;
""")
    require(dependencies == "public.erp_sessions|erp_sessions_identity_scope_fkey",
            "Unexpected truncate dependency graph: " + dependencies)
    cluster.sql(f"""
WITH timing AS (SELECT clock_timestamp() AS issued)
INSERT INTO public.erp_sessions
  (id, issuer, provider_session_id, external_identity_id, organization_id,
   authentication_flow_id, issued_at, expires_at, last_activity_at)
SELECT {u(60)}, issuer, {u(61)}, id, organization_id,
       {u(62)}, issued, issued + interval '8 hours', issued
  FROM public.external_identities CROSS JOIN timing WHERE id = {u(20)};
""")
    fingerprint = """
SELECT (SELECT count(*) FROM public.external_identities),
       (SELECT md5(string_agg(to_jsonb(e)::text, ',' ORDER BY id)) FROM public.external_identities e),
       (SELECT count(*) FROM public.erp_sessions),
       (SELECT md5(string_agg(to_jsonb(s)::text, ',' ORDER BY id)) FROM public.erp_sessions s);
"""
    initial = cluster.sql(fingerprint)
    require(re.fullmatch(r"1[|][0-9a-f]{32}[|]1[|][0-9a-f]{32}", initial),
            "Expected one linked identity and one session fixture")

    # Even an unexpected successful probe must roll back its transaction.
    blocked = cluster.sql("BEGIN; TRUNCATE ONLY public.external_identities RESTRICT; ROLLBACK;", raw=True)
    require(blocked.returncode != 0 and "ERROR:  0A000:" in blocked.stderr and
            'Table "erp_sessions" references "external_identities"' in blocked.stderr,
            "Expected 0A000 from the session FK: " + cluster.redact(blocked.stderr))
    mark("CASE 17A foreign key erp_sessions_identity_scope_fkey rejects identity-only truncate (0A000)")

    # PostgreSQL 17 runs BEFORE TRUNCATE triggers in the explicit table order.
    blocked = cluster.sql(
        "BEGIN; TRUNCATE ONLY public.external_identities, ONLY public.erp_sessions RESTRICT; ROLLBACK;",
        raw=True,
    )
    require(blocked.returncode != 0 and
            "ERROR:  P0001: External identity links cannot be removed" in blocked.stderr and
            re.search(r"\bPL/pgSQL function (?:public[.])?preserve_external_identity\(\)", blocked.stderr),
            "Expected P0001 from preserve_external_identity: " + cluster.redact(blocked.stderr))
    mark("CASE 17B explicit identity-first truncate reaches preserve_external_identity (P0001)")

    triggers = cluster.sql("""
SELECT t.tgname, t.tgenabled, p.proname
  FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
 WHERE NOT t.tgisinternal AND (t.tgtype & 32) = 32
   AND t.tgrelid IN ('public.external_identities'::regclass, 'public.erp_sessions'::regclass)
 ORDER BY t.tgname;
""")
    require(cluster.sql(fingerprint) == initial and triggers.splitlines() == [
        "erp_session_protect_table|O|hsf_guard_erp_session",
        "preserve_external_identity_table|O|preserve_external_identity",
    ], "Truncate probes changed fixture state or trigger configuration")
    mark("CASE 17C identity and session rows unchanged and both BEFORE TRUNCATE guards enabled")
    mark("identity truncate protected")


def run_matrix(cluster, bootstrap, delta, session):
    settings = cluster.sql(
        "SELECT current_setting('server_version'), current_setting('listen_addresses'), "
        "current_setting('password_encryption'), current_setting('ssl'), current_setting('timezone');",
        database="postgres",
    ).split("|")
    require(settings == ["17.12", HOST, "scram-sha-256", "off", "Asia/Dhaka"], "Unsafe or unexpected server settings")
    print(f"ISOLATION: PostgreSQL {settings[0]}, {HOST}:{cluster.port}, {cluster.database}, "
          f"{cluster.cluster}, temporary storage and SCRAM", flush=True)
    cluster.sql(f"CREATE DATABASE {cluster.database};", database="postgres")
    cluster.create_roles()
    cluster.apply_delta(bootstrap)
    require(cluster.sql("SELECT to_regclass('public.organizations');") == "organizations", "Baseline missing")
    mark("baseline bootstrap from accepted schema")

    ddl = delta.read_text(encoding="utf-8")
    cluster.apply_delta(delta)
    require(cluster.sql("SELECT to_regclass('public.com_profile_audits');") == "com_profile_audits", "Delta missing")
    mark("candidate DDL delta committed")
    cluster.apply_delta(session)
    signatures = re.findall(r"(?m)^-- (GRANT EXECUTE ON FUNCTION public[.][^;]+) TO erp_runtime;$",
                            session.read_text(encoding="utf-8"))
    require(len(signatures) == 4, "Unexpected session privilege template")
    cluster.sql("\n".join(f"{grant} TO {cluster.roles['runtime']};" for grant in signatures))
    mark("SESSION functional DDL committed and dedicated function grants applied")
    cluster.verify_catalog()
    mark("Prisma-managed schema matches live disposable catalog")
    cluster.apply_privileges(ddl)
    scope = f"{u(1)},{u(2)},{u(3)}"
    route = '/api/v1/administration/organization-profile'
    cluster.sql(f"""
    INSERT INTO organizations (id,legal_name,short_name,updated_at) VALUES ({u(1)},'Synthetic One','One',now()),({u(11)},'Synthetic Two','Two',now());
    INSERT INTO users (id,organization_id,email,display_name,status,updated_at) VALUES
      ({u(4)},{u(1)},'reader@synthetic.invalid','Synthetic Reader','ACTIVE',now()),
      ({u(5)},{u(1)},'operator@synthetic.invalid','Synthetic Operator','ACTIVE',now()),
      ({u(14)},{u(11)},'unrelated@synthetic.invalid','Synthetic Cross-Org','ACTIVE',now());
    INSERT INTO roles (id,organization_id,code,name,updated_at) VALUES
      ({u(6)},{u(1)},'SYNTHETIC_READER','Synthetic Reader',now()),
      ({u(7)},{u(1)},'SYNTHETIC_OTHER','Synthetic Other',now()),
      ({u(16)},{u(11)},'SYNTHETIC_READER','Synthetic Cross-Org',now());
    INSERT INTO permissions (id,code,module,action) VALUES ({u(8)},'administration.organization.view','administration','organization.view');
    INSERT INTO user_roles (user_id,role_id) VALUES ({u(4)},{u(6)}),({u(4)},{u(16)});
    INSERT INTO role_permissions (role_id,permission_id) VALUES ({u(6)},{u(8)});
    INSERT INTO locations (id,organization_id,code,name,type,updated_at) VALUES
      ({u(3)},{u(1)},'HEAD_OFFICE','Synthetic HO','OFFICE',now()),
      ({u(9)},{u(1)},'OTHER','Synthetic Other','OFFICE',now()),
      ({u(13)},{u(11)},'OTHER','Synthetic Cross-Org','OFFICE',now());
    INSERT INTO operational_units (id,organization_id,code,status) VALUES ({u(2)},{u(1)},'COM','ACTIVE'),({u(12)},{u(11)},'COM','ACTIVE');
    INSERT INTO operational_unit_locations (organization_id,unit_id,location_id,status) VALUES ({scope},'ACTIVE');
    INSERT INTO external_identities (id,issuer,subject,organization_id,user_id) VALUES
      ({u(20)},'https://synthetic-i3c.invalid/auth/v1','synthetic-reader',{u(1)},{u(4)});
    INSERT INTO com_profile_grants (id,organization_id,unit_id,location_id,user_id,role_id,status) VALUES
      ({u(21)},{scope},{u(4)},{u(6)},'ACTIVE');
    INSERT INTO com_profile_releases (environment,organization_id,unit_id,location_id,route) VALUES
      ('ISOLATED_TEST',{scope},'{route}');
    """)
    require(cluster.sql("SELECT state FROM com_profile_releases;") == "DISABLED", "Release default was not disabled")
    mark('default-disabled release')
    audit_cols = '(id,"timestamp",action,decision,reason,correlation_id)'
    tests = [
      ('issuer/subject unique',f"INSERT INTO external_identities (id,issuer,subject,organization_id,user_id) VALUES ({u(30)},'https://synthetic-i3c.invalid/auth/v1','synthetic-reader',{u(1)},{u(5)})",'23505'),
      ('cross-organization identity link',f"INSERT INTO external_identities (id,issuer,subject,organization_id,user_id) VALUES ({u(30)},'https://synthetic-i3c.invalid/auth/v1','wrong-org',{u(1)},{u(14)})",'23503'),
      ('cross-organization role grant',f'UPDATE com_profile_grants SET role_id={u(16)}','23503'),
      ('cross-organization unit membership',f'INSERT INTO operational_unit_locations (organization_id,unit_id,location_id) VALUES ({u(1)},{u(12)},{u(3)})','23503'),
      ('cross-organization location membership',f'INSERT INTO operational_unit_locations (organization_id,unit_id,location_id) VALUES ({u(1)},{u(2)},{u(13)})','23503'),
      ('grant without exact unit-to-location membership',f'UPDATE com_profile_grants SET location_id={u(9)}','23503'),
      ('grant without existing user-role pair',f'UPDATE com_profile_grants SET role_id={u(7)}','23503'),
      ('invalid grant window','UPDATE com_profile_grants SET valid_to=valid_from','23514'),
      ('incomplete grant revocation','UPDATE com_profile_grants SET revoked_at=now()','23514'),
      ('immutable link target',f'UPDATE external_identities SET user_id={u(5)}','P0001'),
      ('immutable link subject',"UPDATE external_identities SET subject='another-subject'",'P0001'),
      ('identity delete protected','DELETE FROM external_identities','P0001'),
      ('release rejects incomplete activation',"UPDATE com_profile_releases SET state='TEST_APPROVED'",'23514'),
      ('release rejects wrong scope',f'UPDATE com_profile_releases SET location_id={u(9)}','23503'),
      ('release rejects production test state',f"INSERT INTO com_profile_releases (environment,organization_id,unit_id,location_id,route,state,activated_at,activated_by_id) VALUES ('PRODUCTION',{scope},'{route}','TEST_APPROVED',now(),{u(5)})",'23514'),
      ('audit rejects allow without internal scope', f"INSERT INTO com_profile_audits {audit_cols} VALUES ({u(31)},now(),'administration.organization.view','ALLOW','AUTHORIZED',{u(32)})",'23514'),
    ]
    for name, q, state in tests:
        cluster.sql(q + ';',expected_error=state)
        mark(name)
        if name == "identity delete protected":
            verify_identity_truncate(cluster)
    cluster.sql(f"INSERT INTO com_profile_audits {audit_cols} VALUES ({u(31)},now(),'administration.organization.view','DENY','INVALID_IDENTITY',{u(32)});", role='runtime')
    require(cluster.sql("SELECT count(*) FROM com_profile_audits;", role="auditor") == "1", "Auditor could not read the inserted row")
    mark('runtime insert and separate auditor read')
    for q in ['UPDATE com_profile_audits SET reason=reason','DELETE FROM com_profile_audits','TRUNCATE com_profile_audits']:
        cluster.sql(q + ';',expected_error='P0001')
        cluster.sql(q + ';',role='runtime',expected_error='42501')
        mark('audit trigger and runtime privilege '+q.split()[0])
    for name, q in [
        ('audit read','SELECT * FROM com_profile_audits'),('identity email read','SELECT email FROM users'),
        ('grant mutation',"UPDATE com_profile_grants SET status='INACTIVE'"),('release mutation',"UPDATE com_profile_releases SET state='DISABLED'"),
        ('audit truncate by auditor','TRUNCATE com_profile_audits'),
    ]:
        cluster.sql(q + ';',role='auditor' if 'by auditor' in name else 'runtime',expected_error='42501')
        mark('forbid '+name)

    cluster.run_http()
    cluster.sql(f"UPDATE external_identities SET revoked_at=now() WHERE id={u(20)};")
    cluster.sql("UPDATE external_identities SET revoked_at=NULL;", expected_error="P0001")
    mark("recorded identity revocation cannot be cleared")
    cluster.verify_recovery()
    cluster.sql(f"GRANT CONNECT ON DATABASE {cluster.database} TO {cluster.roles['runtime']};")
    cluster.run_http("session")
    cluster.verify_session_recovery()


def run_deadline_matrix(cluster, migrations):
    label = cluster.cluster.removeprefix("hsf_com_")
    for environment, database in cluster.bound_databases.items():
        kinds = ("api", "web", "provisioner", "audit", "hook", "client")
        for kind in kinds:
            slot = f"{kind}_{environment}"
            cluster.roles[slot] = f"{slot}_{label}"
            cluster.passwords[slot] = secrets.token_urlsafe(24)
        roles = {kind: cluster.roles[f"{kind}_{environment}"] for kind in kinds}
        cluster.sql(f"CREATE DATABASE {database};", database="postgres")
        cluster.sql(f"REVOKE CONNECT, TEMP ON DATABASE {database} FROM PUBLIC;", database=database)
        cluster.sql("\n".join(
            f"CREATE ROLE {role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT "
            f"PASSWORD {sql_literal(cluster.passwords[f'{kind}_{environment}'])};"
            for kind, role in roles.items()
        ), database=database)
        for script in migrations:
            cluster.apply_delta(script, database=database)
        api, web, hook = (roles[key] for key in ("api", "web", "hook"))
        cluster.apply_privileges(migrations[1].read_text(encoding="utf-8"), database,
                                 f"api_{environment}", f"audit_{environment}")
        cluster.sql(f"""
INSERT INTO public.com_environment_bindings(environment,"database",api_role,web_role)
  VALUES ({sql_literal(environment)}, {sql_literal(database)}, {sql_literal(api)}, {sql_literal(web)});
GRANT CONNECT ON DATABASE {database} TO {web}, {hook}, {roles['provisioner']}, {roles['client']};
GRANT USAGE ON SCHEMA public TO {web}, {roles['provisioner']}, {roles['client']};
GRANT USAGE ON SCHEMA hsf_auth_private TO {hook}, {roles['provisioner']};
GRANT SELECT, INSERT, DELETE ON hsf_auth_private.com_google_roster TO {roles['provisioner']};
GRANT SELECT, UPDATE (enabled) ON hsf_auth_private.com_roster_control TO {roles['provisioner']};
GRANT EXECUTE ON FUNCTION hsf_auth_private.com_before_user_created(jsonb) TO {hook};
GRANT EXECUTE ON FUNCTION public.hsf_create_com_flow(text,text,text,text,text,text,timestamptz,text,uuid,uuid),
  public.hsf_consume_com_flow(text,text,text,text,text,text) TO {web};
GRANT EXECUTE ON FUNCTION public.hsf_com_environment_matches(text,text),
  public.hsf_com_issued_until(text,uuid,text,text,uuid,bigint,bigint,text,text),
  public.hsf_issue_com_erp_session(text,uuid,text,text,uuid,uuid,uuid,bigint,bigint,text,text),
  public.hsf_use_com_completion(text,text,text,uuid,uuid,text,text),
  public.hsf_record_com_activity(text,text,text,uuid,uuid,bigint,text,text),
  public.hsf_revoke_erp_session(text,text,uuid) TO {api};
GRANT EXECUTE ON FUNCTION public.hsf_read_com_roster(text,text) TO {api}, {web};
INSERT INTO organizations (id,legal_name,short_name,updated_at)
  VALUES ({u(1)},'Synthetic Bound Organization','Synthetic',now());
INSERT INTO users (id,organization_id,email,display_name,status,updated_at)
  VALUES ({u(4)},{u(1)},'reader@synthetic.invalid','Synthetic Bound Reader','ACTIVE',now());
INSERT INTO external_identities (id,issuer,subject,organization_id,user_id)
  VALUES ({u(20)},'https://synthetic-deadline.invalid/auth/v1',{u(30)},{u(1)},{u(4)});
INSERT INTO permissions (id,code,module,action)
  VALUES ({u(8)},'administration.organization.view','administration','organization.view');
INSERT INTO roles (id,organization_id,code,name,updated_at)
  VALUES ({u(6)},{u(1)},'SYNTHETIC_READER','Synthetic Reader',now());
INSERT INTO user_roles (user_id,role_id) VALUES ({u(4)},{u(6)});
INSERT INTO role_permissions (role_id,permission_id) VALUES ({u(6)},{u(8)});
INSERT INTO locations (id,organization_id,code,name,type,updated_at)
  VALUES ({u(3)},{u(1)},'HEAD_OFFICE','Synthetic Head Office','OFFICE',now());
INSERT INTO operational_units (id,organization_id,code,status)
  VALUES ({u(2)},{u(1)},'COM','ACTIVE');
INSERT INTO operational_unit_locations (organization_id,unit_id,location_id,status)
  VALUES ({u(1)},{u(2)},{u(3)},'ACTIVE');
INSERT INTO com_profile_grants (id,organization_id,unit_id,location_id,user_id,role_id,status)
  VALUES ({u(21)},{u(1)},{u(2)},{u(3)},{u(4)},{u(6)},'ACTIVE');
INSERT INTO com_profile_releases (environment,organization_id,unit_id,location_id,route)
  VALUES ('ISOLATED_TEST',{u(1)},{u(2)},{u(3)},'/api/v1/administration/organization-profile');
""", database=database)
    cluster.sql("SELECT 1;")
    configuration = {
        "cluster": cluster.cluster, "root": str(cluster.data), "port": cluster.port,
        "databases": cluster.bound_databases, "users": cluster.roles, "passwords": cluster.passwords,
    }
    result = cluster.run(
        ["node", Path(__file__).with_name("com-deadline-postgres.mjs")],
        input_text=json.dumps(configuration), extra_env={"NODE_ENV": "test"}, raw=True,
    )
    print(cluster.redact(result.stdout).strip(), flush=True)
    require(result.returncode == 0, cluster.redact(result.stderr).strip() or
            f"Environment deadline runner exited {result.returncode}")
    web = REPO / "apps/web/node_modules/vitest/vitest.mjs"
    require(web.is_file(), "Installed web runner is missing")
    modeled = cluster.run(
        ["node", web, "--root", REPO / "apps/web", "run", "src/lib/erp-entry.integration.test.ts"],
        raw=True,
    )
    print(cluster.redact(modeled.stdout).strip(), flush=True)
    require(modeled.returncode == 0, cluster.redact(modeled.stderr).strip() or "Modeled web acceptance failed")
    mark("R4 LC-02 real committed candidate checked by bound API runner, modeled web delays omit completion cookie")
    verify_bound_recovery(cluster)


def verify_bound_recovery(cluster):
    alpha = cluster.bound_databases["alpha"]
    sibling = cluster.restore_database
    flow = u(9811)
    callback = "'https://web-alpha.com-test.invalid/auth/com/callback'"
    digest = "'a' || repeat('a',63)"
    arguments = f"'alpha',{flow},'callback',{callback},repeat('b',64),{digest}"
    recovery_provider = u(9820)
    recovery_where = f"WHERE provider_session_id={recovery_provider}"
    active = f"SELECT revoked_at IS NULL FROM erp_sessions {recovery_where};"
    cluster.sql("UPDATE com_profile_releases SET state='DISABLED';", database=alpha)
    require(cluster.sql(f"SELECT hsf_create_com_flow({arguments},clock_timestamp()+interval '4 minutes',NULL,NULL,NULL);",
                        database=alpha, role="web_alpha") == "t", "Could not create pre-backup flow")
    fingerprint = """
SELECT b.environment || '|' || b."database" || '|' ||
  (SELECT md5(coalesce(string_agg(to_jsonb(a)::text, ',' ORDER BY id),'')) FROM com_profile_audits a)
  FROM com_environment_bindings b;
"""
    before = cluster.sql(fingerprint, database=alpha)
    require(cluster.sql(active, database=alpha) == "t", "Expected active pre-backup session")
    dump = cluster.root / "environment-pre-consumption.dump"
    restored = cluster.root / "environment-pre-consumption.sql"
    cluster.run([cluster.program("pg_dump"), "-w", "--format=custom", "--file", dump,
                 *cluster.target(alpha, "owner")], extra_env=cluster.target_environment("owner"))
    consume = f"SELECT count(*) FROM hsf_consume_com_flow({arguments});"
    require(cluster.sql(consume, database=alpha, role="web_alpha") == "1", "Pre-backup flow was not consumed")
    require(cluster.sql(f"SELECT hsf_revoke_erp_session('https://synthetic-deadline.invalid/auth/v1',{u(30)},{recovery_provider});",
                        database=alpha, role="api_alpha") == "t", "Could not revoke post-backup session")
    require(cluster.sql(active, database=alpha) == "f", "Post-backup revocation did not persist")
    mark("R4 R-02 guarded backup preceded flow consumption and session revocation")
    revoked = cluster.sql("SELECT count(*) FROM erp_sessions WHERE revoked_at IS NOT NULL;", database=alpha)
    require(int(revoked) >= 2, "Missing durable revocation fixtures")
    cluster.stop()
    cluster.start()
    require(cluster.sql(fingerprint, database=alpha) == before and
            cluster.sql(consume, database=alpha, role="web_alpha") == "0" and
            cluster.sql(active, database=alpha) == "f" and
            cluster.sql("SELECT count(*) FROM erp_sessions WHERE revoked_at IS NOT NULL;", database=alpha) == revoked,
            "Restart lost environment, replay denial, audit or revocation")
    mark("R4 R-01 restart preserves consumed flows, audit, environment and session revocation")
    cluster.run([cluster.program("pg_restore"), "--exit-on-error", "--file", restored, dump])
    cluster.sql("SELECT 1;", database=sibling)
    cluster.sql(f"DROP DATABASE {sibling};", database="postgres")
    cluster.sql(f"CREATE DATABASE {sibling};", database="postgres")
    cluster.sql(f"REVOKE CONNECT, TEMP ON DATABASE {sibling} FROM PUBLIC;", database=sibling)
    cluster.sql(restored.read_text(encoding="utf-8"), database=sibling, atomic=True)
    require(cluster.sql(fingerprint, database=sibling) == before, "Restored audit or binding differs from backup")
    require(cluster.sql(f"SELECT consumed_at IS NULL FROM com_auth_flows WHERE id={flow};", database=sibling) == "t",
            "Backup did not rewind the consumed flow")
    require(cluster.sql(active, database=sibling) == "t",
            "Backup did not rewind the later session revocation")
    require(cluster.sql("SELECT state FROM com_profile_releases;", database=sibling) == "DISABLED",
            "Restored release must remain disabled")
    for role in ("api_alpha", "web_alpha"):
        refusal = cluster.sql("SELECT 1;", database=sibling, role=role, guarded=False, raw=True)
        require(refusal.returncode != 0 and "does not have CONNECT privilege" in refusal.stderr,
                "Runtime unexpectedly reached restored boundary")
    cluster.sql("UPDATE com_profile_audits SET event_kind=event_kind;", database=sibling, expected_error="P0001")
    mark("R4 R-03 actual sibling rewind under denied CONNECT and disabled release")
    mark("R4 R-05 restored audit fingerprint and environment binding retained and audit mutation denied")
    cluster.sql("""
DELETE FROM com_auth_flows;
UPDATE erp_sessions SET revoked_at=clock_timestamp(), revocation_reason='LOGOUT'
  WHERE revoked_at IS NULL;
""", database=sibling, atomic=True)
    require(cluster.sql("SELECT count(*) FROM com_auth_flows;", database=sibling) == "0" and
            cluster.sql("SELECT count(*) FROM erp_sessions WHERE revoked_at IS NULL;", database=sibling) == "0" and
            cluster.sql(fingerprint, database=sibling) == before, "Restored replay state remained usable")
    require(cluster.sql(f"SELECT count(*) FROM erp_sessions {recovery_where};", database=sibling) == "1" and
            cluster.sql(active, database=sibling) == "f", "Replay marker removed or restored session still usable")
    mark("R4 R-04 restored transient flows invalidated and all replay-marked sessions revoked before reopening")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pg-bin", type=Path, required=True, help="Directory of trusted PostgreSQL binaries")
    parser.add_argument("--environment-deadlines", action="store_true",
                        help="Run the bound deadline matrix after the unchanged legacy and session matrices")
    parser.add_argument("--prepare-only", action="store_true",
                        help="Verify binaries, hashes and offline schema DDL without starting PostgreSQL")
    args = parser.parse_args()
    environment = isolated_environment()
    temp_parent = Path(tempfile.gettempdir()).resolve()
    require(not temp_parent.is_relative_to(REPO), "Temporary storage must be outside the repository")
    bin_dir = args.pg_bin.resolve(strict=True)
    require(bin_dir.is_dir(), "PostgreSQL binary path must be a directory")
    cluster = None
    completed = False
    try:
        with tempfile.TemporaryDirectory(prefix="hsf-com-pg-", dir=temp_parent) as raw_root:
            root = Path(raw_root).resolve()
            require(root.parent == temp_parent and not root.is_relative_to(REPO), "Unsafe temporary storage")
            cluster = DisposablePostgres(root, bin_dir, environment)
            for tool in ("node", "git"):
                require(shutil.which(tool), f"Required program unavailable: {tool}")
            for executable in ("postgres", "pg_ctl", "initdb", "psql", "pg_dump", "pg_restore"):
                version = cluster.run([cluster.program(executable), "--version"])
                require(re.search(r"\b17[.]12\b", version), f"Unsupported PostgreSQL binary: {executable}")
                digest = hashlib.sha256(Path(cluster.program(executable)).read_bytes()).hexdigest()
                print(f"BINARY {executable} SHA256 {digest}", flush=True)
            migrations = cluster.prepare_sql()
            if args.prepare_only:
                return
            try:
                cluster.initialize()
                cluster.start()
                run_matrix(cluster, *migrations[:3])
                if args.environment_deadlines:
                    run_deadline_matrix(cluster, migrations)
                completed = True
            finally:
                cluster.stop()
    finally:
        if cluster is not None:
            if not args.prepare_only:
                with socket.socket() as probe:
                    require(probe.connect_ex((HOST, cluster.port)) != 0, "Residual loopback listener")
            require(not cluster.root.exists(), "Residual temporary storage")
            if args.prepare_only:
                print("Offline preparation complete, no server started, temporary storage removed.", flush=True)
            else:
                print("Disposable server stopped, no loopback listener, and temporary storage removed.", flush=True)
                if completed and args.environment_deadlines:
                    mark("R4 R-06 guarded teardown verified closed listener and removed storage")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, subprocess.SubprocessError) as error:
        raise SystemExit(f"FAIL: {error}") from None
