import base64
import builtins
import contextlib
import io
import json
import sys
import traceback

protocol_in = sys.stdin
sys.stdin = io.StringIO("")

_namespace = {"__name__": "__main__"}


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
    ok, out, err, images = _execute(str(request.get("code", "")))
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
