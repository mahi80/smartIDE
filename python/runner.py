import base64
import builtins
import contextlib
import io
import json
import re
import shlex
import subprocess
import sys
import traceback

protocol_in = sys.stdin
sys.stdin = io.StringIO("")

_namespace = {"__name__": "__main__"}

_IDENTIFIER_CHAIN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$")
_PIP_LAUNCHERS = ("pip", "pip3")


def _no_input(*_args, **_kwargs):
    raise RuntimeError("input() is not supported in the SmartIDE console")


builtins.input = _no_input


def _collect_images():
    images = []
    try:
        import matplotlib.pyplot as plt

        for number in plt.get_fignums():
            figure = plt.figure(number)
            buffer = io.BytesIO()
            figure.savefig(buffer, format="png", dpi=110, bbox_inches="tight")
            images.append(base64.b64encode(buffer.getvalue()).decode("ascii"))
        plt.close("all")
    except Exception:
        pass
    return images


def _execute(code):
    out = io.StringIO()
    err = io.StringIO()
    ok = True
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                value = eval(compile(code, "<smartide>", "eval"), _namespace)
                if value is not None:
                    print(repr(value))
            except SyntaxError:
                exec(compile(code, "<smartide>", "exec"), _namespace)
    except BaseException:
        ok = False
        traceback.print_exc(file=err)
    return ok, out.getvalue(), err.getvalue(), _collect_images()


def _command_line(code):
    stripped = code.strip()
    if not stripped:
        return None
    if stripped.startswith("!"):
        return stripped[1:].strip()
    if stripped == "%pip" or stripped.startswith("%pip "):
        return "pip " + stripped[len("%pip"):].strip()
    if stripped.startswith("%"):
        raise ValueError("Only %pip is supported as a magic command, e.g. %pip install requests.")
    return None


def _pip_argv(command):
    try:
        parts = shlex.split(command)
    except ValueError as exc:
        raise ValueError(f"Could not parse the command: {exc}") from exc
    if not parts:
        raise ValueError("Empty command after '!'.")
    head = parts[0].lower()
    if head in _PIP_LAUNCHERS:
        return [sys.executable, "-m", "pip", *parts[1:]]
    if head in ("python", "python3", "py") and len(parts) >= 3 and parts[1] == "-m" and parts[2].lower() == "pip":
        return [sys.executable, "-m", "pip", *parts[3:]]
    raise ValueError(
        "SmartIDE cells only run pip here, e.g. !pip install requests "
        "(anything else goes in normal Python code)."
    )


def _run_command(command):
    out = io.StringIO()
    err = io.StringIO()
    try:
        argv = _pip_argv(command)
    except ValueError as exc:
        err.write(f"{exc}\n")
        return False, "", err.getvalue(), []
    try:
        completed = subprocess.run(
            argv,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=280,
        )
        out.write(completed.stdout or "")
        err.write(completed.stderr or "")
        return completed.returncode == 0, out.getvalue(), err.getvalue(), []
    except subprocess.TimeoutExpired:
        err.write("pip timed out after 280 seconds.\n")
    except Exception:
        traceback.print_exc(file=err)
    return False, out.getvalue(), err.getvalue(), []


def _complete(expr):
    expr = str(expr or "").strip()
    if not expr or not _IDENTIFIER_CHAIN.match(expr):
        return []
    try:
        value = eval(expr, _namespace)  # noqa: S307 — the user's own kernel namespace
    except Exception:
        value = _resolve_import(expr)
        if value is None:
            return []
    try:
        names = dir(value)
    except Exception:
        return []
    return [name for name in names if not name.startswith("_")][:400]


def _resolve_import(expr):
    import importlib

    parts = expr.split(".")
    try:
        value = importlib.import_module(parts[0])
    except Exception:
        return None
    for part in parts[1:]:
        try:
            value = getattr(value, part)
        except Exception:
            return None
    return value


for raw in protocol_in:
    raw = raw.strip()
    if not raw:
        continue
    try:
        request = json.loads(raw)
    except Exception:
        continue
    if request.get("type") == "shutdown":
        break
    if request.get("type") == "complete":
        sys.stdout.write(
            json.dumps(
                {
                    "type": "complete",
                    "id": request.get("id"),
                    "items": _complete(request.get("expr")),
                }
            )
            + "\n"
        )
        sys.stdout.flush()
        continue
    code = str(request.get("code", ""))
    try:
        command = _command_line(code)
    except ValueError as exc:
        ok, out, err, images = False, "", f"{exc}\n", []
    else:
        if command is None:
            ok, out, err, images = _execute(code)
        else:
            ok, out, err, images = _run_command(command)
    sys.stdout.write(
        json.dumps(
            {
                "id": request.get("id"),
                "ok": ok,
                "stdout": out,
                "stderr": err,
                "images": images,
            }
        )
        + "\n"
    )
    sys.stdout.flush()
