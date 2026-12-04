"""#121 C10 离线工具。输入仅取已核收的 work/<批次>/source，结果写入本批独立目录。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import struct
import subprocess
import sys
import tempfile
import uuid
from contextlib import closing
from datetime import datetime

REPO = Path(__file__).resolve().parents[2]
WORK = Path("E:/tmp/121-C10/work")
MIGRATION = Path("wbs-server/scripts/migrate-retire-task-pool.js")
INSPECT = Path("wbs-server/scripts/inspect-mc-retirement-backup.js")
OBSERVER = Path("scripts/model-center/observe-retirement-paths.cjs")
DB = "task_pool.db"
MARKER = "retire_task_pool_v1"
CODE_PATHS = (
    str(MIGRATION.as_posix()), "wbs-server/routes/model-center",
    "wbs-server/public/assets/js/model-script-gen.js", "wbs-server/public/assets/js/app.js",
    OBSERVER.as_posix(),
)
NEW_ROWS = ("new_versions", "new_histories", "new_protected_paths")
APPROVAL_BY_KIND = {
    "unlinked": "retain_without_model_history", "model_missing": "retain_without_model_history",
    "model_deleted": "retain_without_model_history", "legacy_file": "retain_legacy_file_in_place",
    "ads_inflight": "retire_ads_task_unarchived",
}


class RehearsalError(Exception):
    """拒绝进入下一步，保留当前批次产物。"""


class NotCommitted(RehearsalError):
    """迁移 CLI 的结构化终态明确说明没有提交。"""


class Unverified(RehearsalError):
    """没有可确认的终态，或提交后未能完整核实产物。"""


def require(condition, message):
    if not condition:
        raise RehearsalError(message)


def winpath(path):
    """保留备份中尾点或尾空格的真实文件名。只在文件系统遍历里使用扩展路径。"""
    if os.name == "nt":
        return Path("\\\\?\\" + str(path.absolute()))
    return path.absolute()


def regular_path(path, directory=False):
    info = path.lstat()
    reparse = getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    require(not reparse and not path.is_symlink(), f"拒绝符号链接或目录联接：{path}")
    if directory:
        require(stat.S_ISDIR(info.st_mode), f"须为普通目录：{path}")
    else:
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, f"须为独立普通文件：{path}")
    return path


def check_directories(path):
    for parent in [*reversed(path.parents), path]:
        regular_path(parent, directory=True)


def component(value):
    bad = (not value or value in {".", ".."} or value.endswith((".", " "))
           or re.search(r'[<>:"/\\|?*\x00-\x1f]', value) or Path(value).is_reserved())
    require(not bad, "批次必须是一个有效目录名")
    return value


def sha(path):
    with path.open("rb") as fp:
        return hashlib.file_digest(fp, "sha256").hexdigest()


def load_json(path):
    regular_path(path)
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write_new(path, obj):
    with path.open("x", encoding="utf-8", newline="\n") as fp:
        json.dump(obj, fp, ensure_ascii=False, indent=2, allow_nan=False)
        fp.write("\n")


def digest_json(obj):
    data = json.dumps(obj, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def files_signature(folder, *, omit_candidate_db=False):
    """完整静态树 / 预检拒绝现场，包括目录本身和所有空目录。"""
    entries = []

    def visit(path, rel):
        regular_path(path, directory=True)
        entries.append([rel, "directory"])
        for item in sorted(path.iterdir(), key=lambda p: p.name):
            name = rel + "/" + item.name
            if omit_candidate_db and name == "./wbs-server/" + DB:
                regular_path(item)
                continue
            if item.is_dir():
                visit(item, name)
            else:
                regular_path(item)
                entries.append([name, "file", item.stat().st_size, sha(item)])

    visit(winpath(folder), ".")
    return digest_json(entries)


def read_capture(args, cwd=REPO, env=None):
    return subprocess.run(list(map(str, args)), cwd=cwd, env=env, capture_output=True, check=False)


def git(*args):
    run = read_capture(["git", *args])
    require(run.returncode == 0, "本地 Git 取证失败：" + str(args[0]))
    return run.stdout


def node_env():
    # 依赖从当前平台线复用。调用目标是私有树中的 CLI，无服务启动或外部数据库连接。
    env = os.environ.copy()
    for key in list(env):
        if key.upper() in {"NODE_OPTIONS", "NODE_PATH"}:
            del env[key]
    env["NODE_PATH"] = str(REPO / "wbs-server/node_modules")
    return env


def source_identity(folder, synthetic_root=None):
    cmd = ["node", REPO / INSPECT, "--source", folder, "--fingerprint"]
    receipt = folder / "archive-absent.json"
    if receipt.exists():
        cmd += ["--archive-absent-receipt", receipt]
    if synthetic_root is not None:
        probe = ("const i=require(process.argv[1]);"
                 "console.log(JSON.stringify(i.fingerprintSource(process.argv[2],process.argv[3]||null,process.argv[4])));")
        cmd = ["node", "-e", probe, REPO / INSPECT, folder, receipt if receipt.exists() else "", synthetic_root]
    res = read_capture(cmd, env=node_env())
    require(res.returncode == 0, "源库/静态树指纹检查失败；请用预检工具核收同一份 source")
    doc = json.loads(res.stdout.decode("utf-8-sig"))
    require(doc["batch"] == folder.parent.name, "源指纹批次不符")
    result = {k: doc[k] for k in ("batch", "source_db_sha256", "source_tree_sha256")}
    require(all(re.fullmatch("[a-f0-9]{64}", result[k]) for k in result if k != "batch"), "源指纹格式错误")
    return result


def timestamped(row):
    require(isinstance(row.get("confirmed_by"), str) and row["confirmed_by"].strip(), "缺核收人")
    when = datetime.fromisoformat(row["confirmed_at"])
    require(when.tzinfo is not None and when.utcoffset() is not None, "核收时间应含时区")


def review(batch_dir, identity, *, for_apply, formal):
    path = batch_dir / "preflight.json"
    doc = load_json(path)
    require(doc.get("schema") == "mc-c10-preflight-v1" and doc.get("complete") is True, "预检报告缺失、未完成或类型错误")
    require(all(doc.get(k) == v for k, v in identity.items()), "预检报告对应的批次或源内容已改变")
    require(doc.get("blockers") == [], "存在硬阻断，先按预检报告处理；签字不能解除")
    code_run = read_capture(["node", REPO / INSPECT, "--code-identity"], env=node_env())
    require(code_run.returncode == 0, "不能核实当前预检源码")
    code = json.loads(code_run.stdout.decode("utf-8-sig"))
    require(code == doc.get("code") and code.get("head") == git("rev-parse", "HEAD").decode().strip()
            and (not formal or code.get("committed") is True), "预检报告的代码版本/源码指纹不符")
    findings = doc.get("findings")
    require(isinstance(findings, list), "预检发现清单缺失")
    expected = {}
    for finding in findings:
        key = finding["key"]
        require(isinstance(key, str) and key and key not in expected, "预检发现键缺失或重复")
        task = re.fullmatch(r"task:([1-9]\d*):([a-z_]+)", key)
        require(task and int(task.group(1)) == finding.get("task_id") and task.group(2) in APPROVAL_BY_KIND
                and APPROVAL_BY_KIND[task.group(2)] == finding.get("approval"),
                "此发现的处理不在既有迁移行为内，交负责人再裁定")
        expected[key] = finding["approval"]
    require(doc.get("status") == ("REVIEW_REQUIRED" if expected else "PASS"), "预检状态与发现/阻断不符")
    fingerprint = sha(path)
    decision_hash = None
    decision_path = batch_dir / "decisions.json"
    if for_apply and (expected or decision_path.exists()):
        decision = load_json(decision_path)
        require(decision.get("batch") == identity["batch"] and decision.get("preflight_sha256") == fingerprint,
                "审批回执批次或预检摘要不符")
        seen = set()
        for item in decision["decisions"]:
            key = item["key"]
            require(key in expected and key not in seen and item.get("decision") == expected[key],
                    "审批有重复、额外或不受支持的处理")
            timestamped(item)
            seen.add(key)
        require(seen == expected.keys(), "待裁定事项未逐条签收")
        decision_hash = sha(decision_path)
    return {"preflight_sha256": fingerprint, "preflight_code": doc["code"], "findings": findings}, decision_hash


def copy_regular(source, dest):
    source, dest = Path(source), Path(dest)
    regular_path(source)
    # 所有目标在独占新目录下，再次保护已有文件（含硬链接）。
    with source.open("rb") as src, dest.open("xb") as out:
        shutil.copyfileobj(src, out, 1024 * 1024)


def private_assets(source, job):
    target = job / "assets"
    target.mkdir()
    for name in ("uploads", "archive"):
        origin = source / name
        if not origin.exists():
            require(name == "archive", "uploads 缺失")
            continue
        before = files_signature(origin)
        shutil.copytree(winpath(origin), winpath(target / name), copy_function=copy_regular)
        require(files_signature(target / name) == before, f"{name} 工作复制件与 source 不同")
    return files_signature(target)


def check_head_blob(cloned, name, expected):
    # --path 指向来源仓相对路径，按 Git 属性处理 CRLF；--stdin 取私有树中的实际字节。
    with cloned.open("rb") as compiled_file:
        blob = subprocess.run(["git", "hash-object", "--path", name, "--stdin"], cwd=REPO,
                              stdin=compiled_file, capture_output=True)
    require(blob.returncode == 0 and blob.stdout.decode().strip() == expected,
            f"待执行副本的 Git blob 与 HEAD 不同：{name}")


def code_signature(job, *, copy, formal):
    project = job / "candidate"
    head = git("rev-parse", "HEAD").decode().strip()
    paths = set(git("ls-files", "-z", "--", *CODE_PATHS).decode("utf-8").split("\0")) - {""}
    if formal:
        # 按 HEAD 枚举对象，逐文件核真正将被 Node 执行的副本，不依赖 index 的 stat 缓存。
        records = git("ls-tree", "-r", "-z", head, "--", *CODE_PATHS).decode("utf-8").split("\0")
        blobs = {name: meta.split()[2] for meta, name in (row.split("\t", 1) for row in records if row)}
        require(set(blobs) == paths, "待演练的文件清单与当前平台提交不同")
    else:
        # 首次编写测试时，观察器可能还未加入 index。
        paths.add(OBSERVER.as_posix())
    require(len(paths) > 5 and MIGRATION.as_posix() in paths, "未找到迁移程序或其依赖")
    require(OBSERVER.as_posix() in paths, "提交缺少只读候选观察器")
    hashes = {}
    for name in sorted(p for p in paths if p):
        original, cloned = REPO / name, project / name
        if copy:
            cloned.parent.mkdir(parents=True, exist_ok=True)
            copy_regular(original, cloned)
        regular_path(cloned)
        hashes[name] = sha(original)
        require(sha(cloned) == hashes[name], f"两份迁移代码不一致：{name}")
        if formal:
            check_head_blob(cloned, name, blobs[name])
    return {"head": head, "sources_sha256": digest_json(hashes),
            "candidate_tree_sha256": files_signature(project, omit_candidate_db=True)}


def sqlite_connection(path, mode):
    regular_path(path)
    return sqlite3.connect(path.absolute().as_uri() + "?mode=" + mode, uri=True)


def pristine_database(source, job):
    raw = job / "db-copy"
    raw.mkdir()
    for suffix in ("", "-wal", "-shm", "-journal"):
        origin = source / (DB + suffix)
        if origin.exists():
            copy_regular(origin, raw / (DB + suffix))
    target = job / "pristine.db"
    # 复制 WAL 组后在这份私有文件组上读取完整提交视图，绝不在 source 打开 SQLite。
    with closing(sqlite_connection(raw / DB, "rw")) as src, closing(sqlite3.connect(target)) as dst:
        src.backup(dst)
        require(dst.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "私有封存库完整性检查失败")
        dst.execute("PRAGMA journal_mode=DELETE")


class SqlText(bytes):
    """sqlite3 的 text_factory，使文本与 BLOB 的原始字节可分别核对。"""


def row_hash(row):
    digest = hashlib.sha256()
    for value in row:
        if value is None:
            kind, data = b"N", b""
        elif isinstance(value, SqlText):
            kind, data = b"T", value
        elif isinstance(value, bytes):
            kind, data = b"B", value
        elif isinstance(value, int):
            kind, data = b"I", struct.pack(">q", value)
        elif isinstance(value, float):
            kind, data = b"R", struct.pack(">d", value)
        else:
            raise RehearsalError("无法无损编码 SQLite 列值")
        digest.update(kind + struct.pack(">Q", len(data)))
        digest.update(data)
    return digest.digest()


def logical_database(path):
    with closing(sqlite_connection(path, "ro")) as conn:
        conn.text_factory = SqlText
        require(conn.execute("PRAGMA integrity_check").fetchall() == [(b"ok",)], "SQLite 完整性检查失败")
        objects = list(conn.execute("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name"))
        tables = {}
        for kind, name, _, _ in objects:
            if kind != b"table":
                continue
            label = name.decode("utf-8")
            quoted = '"' + label.replace('"', '""') + '"'
            digests = sorted(row_hash(row) for row in conn.execute("SELECT * FROM " + quoted))
            digest = hashlib.sha256()
            for item in digests:
                digest.update(item)
            tables[label] = {"rows": len(digests), "sha256": digest.hexdigest()}
        return {"schema_sha256": hashlib.sha256(b"".join(row_hash(x) for x in objects)).hexdigest(),
                "objects": len(objects), "tables": tables}


def same_database(expected, actual):
    changed = sorted(k for k in expected["tables"].keys() | actual["tables"].keys()
                     if expected["tables"].get(k) != actual["tables"].get(k))
    require(expected["schema_sha256"] == actual["schema_sha256"] and not changed,
            "逻辑备份不等：schema 或逐表内容不同；差异表 " + ",".join(changed))

def run_cli(job, db, c0, name, flags):
    project, assets = job / "candidate", job / "assets"
    out = job / "results" / name
    out.mkdir()
    refs = {"report": out / "report.md", "manifest": out / "manifest.json",
            "protected_export": out / "protected.json"}
    argv = ["node", "--require", project / OBSERVER, project / MIGRATION, "--db", db, "--uploads", assets / "uploads",
            "--archive", assets / "archive", "--c0", c0]
    for key, value in refs.items():
        argv.extend(["--" + key.replace("_", "-"), value])
    argv.extend(flags)
    receipt = job / "logs" / (name + "-paths.json")
    nonce = uuid.uuid4().hex
    env = node_env()
    env.update(MC_C10_PATH_EVIDENCE=str(receipt), MC_C10_EVIDENCE_NONCE=nonce)
    run = read_capture(argv, cwd=project, env=env)
    stdout = run.stdout.decode("utf-8-sig", "strict")
    stderr = run.stderr.decode("utf-8-sig", "strict")
    log = job / "logs" / (name + ".log")
    with log.open("x", encoding="utf-8") as fp:
        fp.write(f"exit={run.returncode}\nstdout:\n{stdout}\nstderr:\n{stderr}\n")
    terminal = terminal_record(stdout, stderr, log)
    observed = check_path_receipt(job, name, db, nonce, receipt)
    return run.returncode, terminal, refs, observed


def check_path_receipt(job, name, db, nonce, receipt):
    require(receipt.is_file(), "未观察到真实 validatePaths 调用")
    record = load_json(receipt)
    live = job / "candidate/wbs-server" / DB
    refused = name.startswith("refuse-")
    require(record["nonce"] == nonce and isinstance(record["pid"], int) and record["pid"] > 0
            and Path(record["cli"]) == job / "candidate" / MIGRATION
            and record["decision"] == ("refused" if refused else "allowed"), "路径观察与本次调用/原判定不符")
    candidates, observed_db = record["candidates"], record["db"]
    require(Path(observed_db["path"]) == db and Path(observed_db["realpath"]) == db.resolve()
            and observed_db["inode"] not in ("0", None), "观察到的实际 --db 身份不符")
    require(len(candidates) == 2, "真实 CLI 应给出两条业务库候选")
    for item in candidates:
        require(Path(item["path"]) == live and item["realpath"] is not None and
                Path(item["realpath"]) == live.resolve() and item["inode"] not in ("0", None), "观察到的真实候选路径不符")
        same_object = (item["device"], item["inode"]) == (observed_db["device"], observed_db["inode"])
        require(same_object == live.samefile(db) == (name != "dry"), "观察到的业务库文件身份判定不符")
    return {"sha256": sha(receipt), "same_as_db": live.samefile(db), **record}


def terminal_record(stdout, stderr, log):
    messages = []
    for stream, text in (("stdout", stdout), ("stderr", stderr)):
        for line in text.splitlines():
            if line.startswith(("MIGRATION_RESULT ", "MIGRATION_ERROR ")):
                tag, body = line.split(" ", 1)
                try:
                    payload = json.loads(body)
                except ValueError as err:
                    raise Unverified(f"迁移终态 JSON 损坏，保持现场并检查 {log}") from err
                messages.append((stream, tag, payload))
    if len(messages) != 1 or not isinstance(messages[0][2], dict):
        raise Unverified(f"没有唯一有效的迁移终态，保持现场并检查 {log}")
    return messages[0]


def success(result, *, mode, repeated):
    code, (stream, tag, summary), refs, _ = result
    if code != 0 or stream != "stdout" or tag != "MIGRATION_RESULT":
        message = f"exit={code}，{tag}，phase={summary.get('phase')}，committed={summary.get('committed')}"
        if (code == 1 and stream == "stderr" and tag == "MIGRATION_ERROR" and summary.get("final") is True
                and summary.get("verified") is False and summary.get("committed") is False and summary.get("applied") is False):
            raise NotCommitted("本次未提交：" + message)
        raise Unverified("终态未验明，保留现场核库：" + message)
    for key, value in refs.items():
        require(Path(summary["outputs"][key]) == value, "迁移产物路径不符")
    data = load_json(refs["manifest"])
    report = data["report"]
    applying = mode == "apply"
    for obj in (summary, data, report):
        require(obj["mode"] == mode and obj["applied"] is applying and obj["committed"] is applying
                and obj["already_applied"] is repeated and obj["counts"] == data["counts"], "终态/模式/计数不一致")
    for obj in (data, report):
        require(obj["marker"] == MARKER and obj["final"] is True and obj["verified"] is True, "清单未验明")
    require(report["verified_on_private_copy"] is (not applying) and report["c0_diff"]["provided"] is True,
            "未使用指定 C0，或干跑验证标识不符")
    checks = report["reconciliation"]["checks"]
    require(checks and all(item.get("ok") is True for item in checks), "集合对拍未验明")
    require(report["api_readability"]["listener_started"] is False, "离线读包检查报告不符")
    regular_path(refs["report"])
    markdown = refs["report"].read_text(encoding="utf-8")
    require(markdown.startswith("# #121 C2 迁移对照报告") and MARKER in markdown and f"模式：{mode}" in markdown,
            "Markdown 非成功报告或与清单不符")
    blocks = re.findall(r"^```json\n(.*?)\n```$", markdown, re.MULTILINE | re.DOTALL)
    require(len(blocks) == 2 and json.loads(blocks[0]) ==
            {k: report[k] for k in ("reconciliation", "api_readability")} and json.loads(blocks[1]) ==
            {k: report[k] for k in ("c0_diff", "unlinked_tasks", "inflight_snapshot_tasks", "companion", "special_directories", "warnings")},
            "Markdown 集合对拍/C0/例外段与 manifest 不符")
    ids = [int(m) for m in re.findall(r"^\| (\d+) \|", markdown, re.MULTILINE)]
    require(ids == [row["id"] for row in report["models"]], "Markdown 逐模型表缺行或身份不同")
    protected = load_json(refs["protected_export"])
    require(isinstance(protected, list) and len(protected) == report["counts"]["protected_count"], "保护导出计数不符")
    if repeated:
        require(all(data["counts"][k] == 0 for k in NEW_ROWS), "重跑仍新建版本/历史/保护条目")
    return data["counts"], protected


def gate_matrix(job, live_db, c0):
    rows = []
    untouched = files_signature(live_db.parent)
    for mask in range(7):
        name = f"refuse-{mask:03b}"
        flags = ["--in-place"] if mask & 4 else []
        flags.append("--apply" if mask & 2 else "--dry-run")
        if mask & 1:
            flags.extend(["--backup", job / "results" / name / "backup.db"])
        code, (stream, tag, outcome), refs, observation = run_cli(job, live_db, c0, name, flags)
        require(code == 1 and stream == "stderr" and tag == "MIGRATION_ERROR" and outcome["final"] is True
                and outcome["verified"] is False and outcome["committed"] is False and outcome["applied"] is False
                and outcome["code"] == "MC_MIGRATION_PREFLIGHT" and outcome["phase"] == "preflight"
                and "业务库原地迁移须--in-place --apply --backup" in (outcome.get("message") or ""), f"{name} 没有拒在业务库原地门")
        require(not any(refs["report"].parent.iterdir()), f"{name} 拒绝后仍有产物")
        require(files_signature(live_db.parent) == untouched, f"{name} 拒绝后输入或 scratch 变化")
        rows.append({"mask_inplace_apply_backup": f"{mask:03b}", "exit": code, "error": outcome["code"],
                     "log_sha256": sha(job / "logs" / (name + ".log")), "paths": observation})
    return rows


def verify_sql_state(db, protected):
    with closing(sqlite_connection(db, "ro")) as conn:
        rows = conn.execute("SELECT detail FROM mc_migrations WHERE name=?", (MARKER,)).fetchall()
        require(len(rows) == 1, "迁移标记缺失或重复")
        db_rows = list(conn.execute("SELECT rel_path,kind,source FROM mc_protected_paths ORDER BY rel_path"))
        export = sorted((x["rel_path"], x["kind"], x["source"]) for x in protected)
        require(sorted(db_rows) == export and json.loads(rows[0][0])["protected_count"] == len(export),
                "数据库保护条目、导出与标记不一致")


def checked_decisions(pristine, migrated, findings):
    def histories(conn, task_id):
        return conn.execute("""
            SELECT model_id, after_value FROM model_change_logs WHERE action='LEGACY_TASK'
            AND CASE WHEN json_valid(after_value) THEN json_extract(after_value, '$.task_id') END = ?
        """, (task_id,)).fetchall()

    checked = []
    with closing(sqlite_connection(pristine, "ro")) as old, closing(sqlite_connection(migrated, "ro")) as new:
        for f in findings:
            task_id = f["task_id"]
            action = f["approval"]
            if action == "retain_without_model_history":
                require(sorted(histories(new, task_id)) == sorted(histories(old, task_id)), "NO_MODEL 裁定与新增历史不符")
            elif action == "retain_legacy_file_in_place":
                # 准入与收尾分别校验整棵静态树；单条还要绑回数据库里同一个原文件引用。
                sql = "SELECT file_path FROM task_pool WHERE id=?"
                before, after = old.execute(sql, (task_id,)).fetchone(), new.execute(sql, (task_id,)).fetchone()
                require(before and before == after and hashlib.sha256(after[0].encode("utf-8")).hexdigest() == f["file_path_sha256"],
                        "旧单文件保留裁定与落库引用不符")
            elif action == "retire_ads_task_unarchived":
                model = f["model_id"]
                effects = f["effects"]
                sql = "SELECT status FROM data_models WHERE id=?"
                before = old.execute(sql, (model,)).fetchone()[0]
                after = new.execute(sql, (model,)).fetchone()[0]
                require(before == effects["model_status_before"] and after == effects["model_status_after"]
                        and not (after == "ONLINE" and before != "ONLINE"), "ADS 裁定与迁移状态不符")
                task_status = new.execute("SELECT status FROM task_pool WHERE id=?", (task_id,)).fetchone()[0]
                recorded = [json.loads(data) for mid, data in histories(new, task_id) if mid == model]
                require(task_status == f["status"] == effects["task_status_after"] and task_status != "ARCHIVED"
                        and any(h.get("retired_unarchived") is True and h.get("package_id") is None
                                and h.get("status") == task_status for h in recorded), "ADS 在途任务归档/打包行为与裁定不符")
                for rec_id in effects["invalidate_record_ids"]:
                    require(new.execute("SELECT invalidated FROM model_test_records WHERE id=? AND model_id=?",
                                        (rec_id, model)).fetchone() == (1,), "ADS 验收记录失效范围与裁定不符")
            else:
                raise RehearsalError("未知裁定无落库核对方法")
            checked.append({"key": f["key"], "decision": action})
    return checked


def batch_dir(work, batch):
    path = work / component(batch)
    check_directories(path / "source")
    return path


def inputs(where, c0, *, for_apply, synthetic_root=None):
    regular_path(c0)
    require(c0.is_absolute(), "--c0 须传绝对路径")
    baseline = load_json(c0)
    require(isinstance(baseline.get("models"), list), "C0 输入缺 models 数组")
    source = where / "source"
    identity = source_identity(source, synthetic_root)
    report_identity, decisions_hash = review(where, identity, for_apply=for_apply, formal=synthetic_root is None)
    return {"source": identity, **report_identity, "c0_sha256": sha(c0)}, decisions_hash


def prepare(where, c0, *, synthetic_root=None):
    verified, _ = inputs(where, c0, for_apply=False, synthetic_root=synthetic_root)
    job = where / ("run-" + uuid.uuid4().hex)
    job.mkdir()
    print(f"run={job.name}", flush=True)
    (job / "logs").mkdir()
    (job / "results").mkdir()
    source = where / "source"
    code = code_signature(job, copy=True, formal=synthetic_root is None)
    require(code["head"] == verified["preflight_code"]["head"], "准备期间平台 HEAD 变化，请重新核收")
    assets = private_assets(source, job)
    copy_regular(c0, job / "c0.json")
    require(sha(job / "c0.json") == verified["c0_sha256"], "C0 复制件变化")
    pristine_database(source, job)
    pristine = job / "pristine.db"
    pristine_hash = sha(pristine)
    live_db = job / "candidate/wbs-server" / DB
    copy_regular(pristine, live_db)
    require(not pristine.samefile(live_db) and not (source / DB).samefile(live_db), "库副本物理身份重复")
    refusals = gate_matrix(job, live_db, job / "c0.json")
    dry = run_cli(job, pristine, job / "c0.json", "dry", ["--dry-run"])
    counts, _ = success(dry, mode="dry-run", repeated=False)
    require(sha(pristine) == pristine_hash and sha(live_db) == pristine_hash and not list(job.glob("mc-migration-dry-*")),
            "干跑改变输入或留下 scratch")
    require(files_signature(job / "assets") == assets and source_identity(source, synthetic_root) == verified["source"], "干跑后来源或工作静态根变化")
    state = {**verified, "code": code, "assets_sha256": assets, "pristine_sha256": pristine_hash,
             "dry_outputs_sha256": files_signature(job / "results/dry"), "dry_counts": counts,
             "dry_paths": dry[3], "gates": refusals, "run": job.name}
    write_new(job / "prepared.json", state)
    print("PREPARED 7/7 组合已按业务库门拒绝；普通私有副本干跑已验明。")
    return job


def apply(where, run, c0, *, synthetic_root=None):
    require(re.fullmatch(r"run-[a-f0-9]{32}", run), "run 身份格式错误")
    job = where / run
    check_directories(job / "candidate/wbs-server")
    require(not (job / "candidate/.git").exists(), "候选目录不应带 Git 重定向")
    state = load_json(job / "prepared.json")
    verified, decisions_hash = inputs(where, c0, for_apply=True, synthetic_root=synthetic_root)
    require(state["run"] == run and all(state.get(k) == value for k, value in verified.items()), "批次、预检或 C0 与 prepare 不同")
    require(len(state["gates"]) == 7, "prepare 的原地门拒绝证据不全")
    live_db = regular_path(job / "candidate/wbs-server" / DB)
    pristine = regular_path(job / "pristine.db")
    for mask, evidence in enumerate(state["gates"]):
        label = f"{mask:03b}"
        name = "refuse-" + label
        observed = check_path_receipt(job, name, live_db, evidence["paths"]["nonce"], job / "logs" / (name + "-paths.json"))
        require(evidence == {"mask_inplace_apply_backup": label, "exit": 1, "error": "MC_MIGRATION_PREFLIGHT",
                             "log_sha256": sha(job / "logs" / f"refuse-{label}.log"), "paths": observed} and
                not any((job / "results" / f"refuse-{label}").iterdir()), "原地门拒绝现场已变化")
    require(state["dry_paths"] == check_path_receipt(job, "dry", pristine, state["dry_paths"]["nonce"],
                                                     job / "logs/dry-paths.json"), "干跑候选证据已变化")
    require(code_signature(job, copy=False, formal=synthetic_root is None) == state["code"]
            and sha(job / "c0.json") == state["c0_sha256"], "代码或 C0 已变化")
    require(files_signature(job / "assets") == state["assets_sha256"] and
            files_signature(job / "results/dry") == state["dry_outputs_sha256"], "预演静态树或干跑产物变化")
    require(not live_db.samefile(where / "source" / DB) and not live_db.samefile(pristine), "拒绝库别名")
    require(sha(live_db) == sha(pristine) == state["pristine_sha256"] and
            not any(Path(str(db) + suf).exists() for db in (live_db, pristine) for suf in ("-wal", "-journal", "-shm")),
            "候选库/参照库与干跑时不同")
    before = logical_database(pristine)
    # 每个 job 只进入一次实跑，失败也保留，避免清理时/终态不明后重试同目录。
    write_new(job / "apply-started.json", {"run": run, "decisions_sha256": decisions_hash})
    try:
        evidence = {"run": run, **verified, "code": state["code"], "decisions_sha256": decisions_hash, "runs": []}
        for name, repeated in (("first", False), ("repeat", True)):
            backup = job / "results" / name / "backup.db"
            previous_hash = sha(live_db)
            require(files_signature(job / "candidate", omit_candidate_db=True) == state["code"]["candidate_tree_sha256"],
                    "候选代码树在实跑前出现新增、删除或变更")
            result = run_cli(job, live_db, job / "c0.json", name, ["--in-place", "--apply", "--backup", backup])
            counts, protected = success(result, mode="apply", repeated=repeated)
            if not repeated:
                require(counts == state["dry_counts"], "首次实跑和干跑汇总不一致")
            verify_sql_state(live_db, protected)
            decisions = checked_decisions(pristine, live_db, verified["findings"])
            same_database(before, logical_database(backup))
            after = logical_database(live_db)
            if repeated:
                same_database(before, after)
                require(sha(live_db) == previous_hash, "幂等重跑改变库字节")
            else:
                for table in ("task_pool", "task_attachments", "task_operation_logs", "task_transfers"):
                    require(before["tables"].get(table) == after["tables"].get(table),
                            f"迁移不得改动历史任务行：{table}")
            evidence["runs"].append({"name": name, "counts": counts, "backup_logically_equal": True, "paths": result[3],
                                     "verified_decisions": decisions,
                                     "backup_file_sha256": sha(backup), "before": before, "after": after})
            before = after
        require(files_signature(job / "assets") == state["assets_sha256"] and
                source_identity(where / "source", synthetic_root) == verified["source"], "实跑后静态树或来源变化")
        require(sha(where / "preflight.json") == verified["preflight_sha256"] and
                (decisions_hash is None or sha(where / "decisions.json") == decisions_hash),
                "实跑期间预检或逐项裁定回执已变化")
        write_new(job / "verified.json", evidence)
        print("VERIFIED 原地三件齐备成功，首次/重跑两份备份均逐表相等，重跑零增量。")
    except NotCommitted as err:
        if name == "first":
            raise
        raise Unverified("首次操作已提交；幂等复核中止：" + str(err)) from err
    except (OSError, ValueError, KeyError, TypeError, sqlite3.Error, RehearsalError) as err:
        raise Unverified("原地实跑已开始，保留该 run 现场：" + str(err)) from err

def self_test():
    # 所有输入、签字和输出都在本进程私有目录；CLI 仍使用真正的模型迁移和路径判定。
    with tempfile.TemporaryDirectory(prefix="c10-rehearse-") as temp:
        where = Path(temp) / "synthetic"
        source = where / "source"
        source.mkdir(parents=True)
        seed = """
const fs = require('node:fs'), path = require('node:path');
const te = require('./wbs-server/scripts/lib/test-env'), f = require('./wbs-server/scripts/lib/mc-retire-test-core');
async function seed() {
    if (Object.keys(process.env).some(k => ['TEST_TARGET','TEST_LIVE_URL','TEST_INSTANCE','TEST_BASE_URL','TEST_DB_PATH','TEST_JWT_SECRET'].includes(k.toUpperCase()))) throw Error('self-test 须自起实例');
    await te.ready();
    try {
        if (!te.env().selfStarted) throw Error('self-test 须自起实例');
        const src = await f.fixture({oneModel: true}), dest = process.argv[1];
        fs.copyFileSync(src.dbFile, path.join(dest, 'task_pool.db'), fs.constants.COPYFILE_EXCL);
        for (const name of ['uploads','archive']) fs.cpSync(src.roots[name], path.join(dest, name), {recursive:true});
    } finally { await te.teardown(); }
}
seed().catch(e => {console.error(e.message); process.exitCode=1;});
"""
        result = read_capture(["node", "-e", seed, source], env=node_env())
        require(result.returncode == 0, "合成旧库构造失败：" + result.stderr.decode("utf-8", "replace")[-900:])
        with closing(sqlite_connection(source / DB, "rw")) as conn:
            conn.executescript("""
                CREATE TABLE c10_content(id INTEGER PRIMARY KEY, v, label TEXT);
                CREATE TABLE c10_keys(pk TEXT PRIMARY KEY, n INTEGER) WITHOUT ROWID;
                CREATE TRIGGER c10_trg AFTER DELETE ON c10_content BEGIN SELECT 1; END;
                CREATE INDEX c10_idx ON c10_content(label);
                CREATE VIEW c10_view AS SELECT label FROM c10_content;
                INSERT INTO c10_keys VALUES ('唯一',9223372036854775807);
                INSERT INTO c10_content VALUES (1,x'0041ff','相同'), (2,x'0041ff','相同');
                INSERT INTO task_pool(id,linked_model_id,status,title,created_at,review_time,file_path)
                  VALUES (123,999,'ARCHIVED','合成例外','2026-01-01 00:00:00','2026-01-02 00:00:00','legacy.sql');
                INSERT INTO data_models(id,table_name,layer,config_mode,config_rev,status,is_deleted,dim_config)
                  VALUES (59,'fixture_shell_df','DWD','standard',1,'CREATED',0,
                    '{"dwdConfig":{"primaryKeys":[]},"sourceTables":[],"selectedFields":[],"derivedFields":[]}');
                INSERT INTO data_models(id,table_name,layer,config_mode,config_rev,status,is_deleted)
                  VALUES (61,'ads_c10_fixture_df','ADS','custom',1,'CREATED',0);
                INSERT INTO task_pool(id,linked_model_id,status,title,created_at)
                  VALUES (124,61,'OPEN','合成 ADS 在途','2026-01-01 00:00:00');
            """)
        (source / "uploads/legacy.sql").write_text("SELECT 123", encoding="utf-8")
        c0 = where / "c0.json"
        write_new(c0, {"models": []})
        ident = source_identity(source, temp)
        inspect_code = ("require(process.argv[1]).inspect({source:process.argv[2],report:process.argv[3]},process.argv[4])"
                        ".then(r=>{process.exitCode={PASS:0,REVIEW_REQUIRED:2,BLOCKED:3}[r.status]})"
                        ".catch(e=>{console.error(e.message);process.exitCode=1});")
        inspected = read_capture(["node", "-e", inspect_code, REPO / INSPECT, source, where / "preflight.json", temp], env=node_env())
        preflight = load_json(where / "preflight.json")
        original_report = (where / "preflight.json").read_bytes()
        require(inspected.returncode == 2 and preflight["status"] == "REVIEW_REQUIRED" and not preflight["blockers"],
                "合成夹具预检应仅有待裁定项，收到：" + str(preflight.get("blockers")))
        decisions = {item["key"]: item["approval"] for item in preflight["findings"]}
        require(decisions == {"task:123:model_missing": "retain_without_model_history",
                              "task:123:legacy_file": "retain_legacy_file_in_place",
                              "task:124:ads_inflight": "retire_ads_task_unarchived"}, "合成夹具预期三个不同类别的待裁定项")
        prepared = prepare(where, c0, synthetic_root=temp)

        def rejected(label, action, expected):
            try:
                action()
            except (RehearsalError, FileNotFoundError) as e:
                require(expected in str(e), f"{label} 拒绝原因不同，收到 {e}")
                print("PASS " + label)
            else:
                raise RehearsalError(label + " 本应拒绝")

        def approved_apply():
            apply(where, prepared.name, c0, synthetic_root=temp)

        tracked_name = "wbs-server/routes/model-center/version-codec.js"
        expected_blob = git("rev-parse", "HEAD:" + tracked_name).decode().strip()
        replica = where / "blob-check.js"
        replica.write_bytes(git("cat-file", "blob", expected_blob))
        check_head_blob(replica, tracked_name, expected_blob)
        with replica.open("ab") as target:
            target.write(b"\n// synthetic drift\n")
        rejected("私有代码字节偏离 Git 提交", lambda: check_head_blob(replica, tracked_name, expected_blob),
                 "Git blob 与 HEAD 不同")
        rejected("缺逐项裁定时未开始实跑", approved_apply, "decisions.json")
        wrong = {"batch": where.name, "preflight_sha256": sha(where / "preflight.json"), "decisions": []}
        write_new(where / "decisions.json", wrong)
        rejected("空签不能放行 review 项", approved_apply, "未逐条签收")
        require(not (prepared / "apply-started.json").exists(), "拒绝时应未开始")
        (where / "decisions.json").unlink()
        wrong["decisions"] = [{"key": key, "decision": action, "confirmed_by": "合成核收人",
                               "confirmed_at": "2026-12-01T12:00:00+08:00"} for key, action in decisions.items()]
        by_key = {item["key"]: item for item in wrong["decisions"]}
        by_key["task:123:legacy_file"]["decision"] = decisions["task:123:model_missing"]
        write_new(where / "decisions.json", wrong)
        rejected("同一任务的无模型留存裁定不能放行旧文件", approved_apply, "不受支持的处理")
        (where / "decisions.json").unlink()
        by_key["task:123:legacy_file"]["decision"] = decisions["task:123:legacy_file"]
        write_new(where / "decisions.json", wrong)
        (where / "preflight.json").unlink()
        old_code = dict(preflight["code"])
        preflight["code"] = {**old_code, "sources_sha256": "0" * 64}
        write_new(where / "preflight.json", preflight)
        rejected("预检使用另一版源码", approved_apply, "代码版本/源码指纹不符")
        (where / "preflight.json").unlink()
        preflight["code"] = old_code
        # 原报告是预检工具按自己的 JSON 序列化写出的，审批绑定其精确字节。
        (where / "preflight.json").write_bytes(original_report)
        drift = source / "uploads" / "after-inspection.txt"
        drift.write_text("合成差异", encoding="utf-8")
        rejected("预检后源树多一个文件", approved_apply, "源内容已改变")
        drift.unlink()
        foreign = prepared / "candidate/wbs-server/routes/model-center/package.json"
        foreign.write_text('{"type":"module"}', encoding="utf-8")
        rejected("新增可改变模块加载的包配置", approved_apply, "代码或 C0 已变化")
        foreign.unlink()
        approved_apply()
        out = load_json(prepared / "verified.json")
        require(len(out["runs"]) == 2 and all(item["backup_logically_equal"] for item in out["runs"]),
                "两次回执均须落盘")
        print("PASS 七个拒绝不写、普通副本干跑、首次原地与幂等回执")
        for row in load_json(prepared / "prepared.json")["gates"]:
            print(f"  {row['mask_inplace_apply_backup']}  exit={row['exit']}  {row['error']}")
        for item in out["runs"]:
            counts = item["counts"]
            print(f"  {item['name']}  备份逻辑相同：{len(item['before']['tables'])} 张表、{item['before']['objects']} 个 schema 对象；"
                  f"新增版本={counts['new_versions']}，历史={counts['new_histories']}，保护条目={counts['new_protected_paths']}")
        gates = load_json(prepared / "prepared.json")
        path_records = ([row["paths"] for row in gates["gates"]] + [gates["dry_paths"]] +
                        [row["paths"] for row in out["runs"]])
        require(len({row["nonce"] for row in path_records}) == 10 and
                all(len(row["candidates"]) == 2 for row in path_records), "十次迁移子进程的候选证据必须逐次独立")
        print("PASS 实际路径门观察 10/10（每次两条候选，干跑异文件，七拒和两次原地执行均同文件）")
        print("PATH_EVIDENCE " + json.dumps({"candidate_tree_sha256": out["code"]["candidate_tree_sha256"],
              "run": prepared.name, "records": dict(zip(
                  [f"refuse-{i:03b}" for i in range(7)] + ["dry", "first", "repeat"], path_records))}, ensure_ascii=False))
        # 只改本次测试的私有源码，第一候选仍然命中、原门仍然正确拒绝。手填两条期望路径会漏掉这个实参变化。
        cli_file = prepared / "candidate" / MIGRATION
        original = cli_file.read_bytes()
        candidate_arg = b"path.join(S.mainWorkspace(PROJECT), 'wbs-server/task_pool.db')"
        require(original.count(candidate_arg) == 1, "真实候选变异锚点变化")
        cli_file.write_bytes(original.replace(candidate_arg, b"path.join(PROJECT, 'wbs-server/public/assets/js/app.js')"))
        rejected("第一候选正确但第二候选实际指错文件",
                 lambda: run_cli(prepared, prepared / "candidate/wbs-server" / DB, prepared / "c0.json",
                                 "refuse-mutated-second-candidate", ["--dry-run"]), "真实候选路径不符")
        cli_file.write_bytes(original)
        # 同行数、同 schema 换值，以及只删索引，不得误把这两份库判成相同。
        sample = prepared / "pristine.db"
        expected = logical_database(sample)
        altered = where / "altered.db"
        copy_regular(sample, altered)
        with closing(sqlite_connection(altered, "rw")) as db:
            db.execute("UPDATE c10_content SET v=? WHERE id=1", (b"\x00A\xfe",))
            db.commit()
        rejected("BLOB 单字节变化", lambda: same_database(expected, logical_database(altered)), "c10_content")
        altered.unlink()
        copy_regular(sample, altered)
        with closing(sqlite_connection(altered, "rw")) as db:
            db.execute("DROP INDEX c10_idx")
            db.commit()
        rejected("仅索引定义变化", lambda: same_database(expected, logical_database(altered)), "schema")
        rejected("stdout 有成功行但另有错误终态",
                 lambda: terminal_record('MIGRATION_RESULT {}', 'MIGRATION_ERROR {}', '合成回执'), "唯一有效")
        rejected("未知提交不能判作通过",
                 lambda: success((3, ("stderr", "MIGRATION_ERROR", {"committed": "unknown"}), {}, None),
                                 mode="apply", repeated=False), "终态未验明")
        (where / "preflight.json").unlink()
        preflight["blockers"] = [{"key": "ads:example"}]
        preflight["status"] = "BLOCKED"
        write_new(where / "preflight.json", preflight)
        rejected("硬阻断有签亦不放行", lambda: review(where, ident, for_apply=True, formal=False), "存在硬阻断")
        print("PASS source 数据库及两静态根指纹维持初值")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="command", required=True)
    for name in ("prepare", "apply"):
        sub = modes.add_parser(name)
        sub.add_argument("--batch", required=True)
        sub.add_argument("--c0", required=True, type=Path)
        if name == "apply":
            sub.add_argument("--run", required=True)
    modes.add_parser("self-test")
    args = parser.parse_args()
    if args.command == "self-test":
        self_test()
        return
    where = batch_dir(WORK, args.batch)
    if args.command == "prepare":
        prepare(where, args.c0)
    else:
        apply(where, args.run, args.c0)


if __name__ == "__main__":
    try:
        main()
    except Unverified as err:
        print("STOP " + str(err), file=sys.stderr)
        sys.exit(3)
    except (RehearsalError, OSError, ValueError, KeyError, TypeError, sqlite3.Error) as err:
        sys.exit("STOP " + str(err))
