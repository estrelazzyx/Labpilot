import json
import shlex
from typing import List, Mapping, Sequence


_MISSING = object()


def _as_mapping(value: object) -> Mapping[str, object]:
    if isinstance(value, Mapping):
        return value
    return {}


def _pick(
    sources: Sequence[Mapping[str, object]], keys: Sequence[str]
) -> object:
    for source in sources:
        for key in keys:
            if key in source:
                return source[key]
    return _MISSING


def _render_value(value: object) -> str:
    if value is _MISSING or value is None:
        return "未提供"
    if isinstance(value, str):
        return value if value else "无"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, (Mapping, list, tuple)):
        if not value:
            return "无"
        return "```json\n{}\n```".format(
            json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True)
        )
    return str(value)


def _render_inline(value: object) -> str:
    rendered = _render_value(value)
    if "\n" not in rendered:
        return rendered
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


def _render_argv(value: object) -> str:
    if value is _MISSING or value is None:
        return "未提供"
    if isinstance(value, str):
        command = value
    elif isinstance(value, Sequence) and not isinstance(value, (bytes, bytearray)):
        command = shlex.join([str(argument) for argument in value])
    else:
        return _render_value(value)

    fence = "```"
    while fence in command:
        fence += "`"
    return "{}sh\n{}\n{}".format(fence, command, fence)


def generate_report(facts: Mapping[str, object]) -> str:
    """Render a Markdown experiment report without inferring unprovided facts."""
    project_fact = facts.get("project", _MISSING)
    project = _as_mapping(project_fact)
    environment = _as_mapping(facts.get("environment", _MISSING))
    metrics = _as_mapping(facts.get("metrics", _MISSING))
    best = _as_mapping(facts.get("best", _MISSING))

    if project:
        project_details = {
            key: value
            for key, value in project.items()
            if key not in {"commit", "commit_sha", "git_commit"}
        }
        rendered_project: object = project_details if project_details else _MISSING
    else:
        rendered_project = project_fact

    goal = _pick((facts,), ("goal", "objective"))
    commit = _pick(
        (facts, project),
        ("commit", "commit_sha", "git_commit"),
    )
    hardware = _pick((facts, environment), ("hardware",))
    software = _pick((facts, environment), ("software",))
    parameters = _pick((facts,), ("parameters", "params"))
    dataset = _pick((facts,), ("dataset",))
    metrics_value = facts.get("metrics", _MISSING)
    best_epoch = _pick((facts, best, metrics), ("best_epoch", "epoch"))
    best_accuracy = _pick(
        (facts, best, metrics),
        ("best_accuracy", "accuracy"),
    )
    duration = _pick(
        (facts,),
        ("duration", "duration_seconds", "elapsed_time", "elapsed_seconds"),
    )
    max_gpu_memory = _pick(
        (facts,),
        (
            "max_gpu_memory",
            "max_gpu_memory_mb",
            "max_memory",
            "peak_gpu_memory",
        ),
    )
    exceptions = _pick((facts,), ("exceptions", "exception", "errors"))
    checkpoint = _pick((facts,), ("checkpoint", "checkpoint_path"))
    argv = _pick((facts,), ("argv", "reproduction_argv"))
    conclusion = _pick((facts,), ("conclusion",))
    limitations = _pick((facts,), ("limitations", "limits"))

    lines: List[str] = [
        "# 实验报告",
        "",
        "## 目标",
        _render_value(goal),
        "",
        "## 项目与 Commit",
        "### 项目",
        _render_value(rendered_project),
        "",
        "### Commit",
        _render_value(commit),
        "",
        "## 硬件与软件环境",
        "### 硬件",
        _render_value(hardware),
        "",
        "### 软件",
        _render_value(software),
        "",
        "## 参数",
        _render_value(parameters),
        "",
        "## 数据集",
        _render_value(dataset),
        "",
        "## 指标",
        _render_value(metrics_value),
        "",
        "- 最佳 epoch: {}".format(_render_inline(best_epoch)),
        "- 最佳 accuracy: {}".format(_render_inline(best_accuracy)),
        "",
        "## 耗时与显存",
        "- 耗时: {}".format(_render_inline(duration)),
        "- 最大显存: {}".format(_render_inline(max_gpu_memory)),
        "",
        "## 异常",
        _render_value(exceptions),
        "",
        "## Checkpoint",
        _render_value(checkpoint),
        "",
        "## 复现 argv",
        _render_argv(argv),
        "",
        "## 结论",
        _render_value(conclusion),
        "",
        "## 限制",
        _render_value(limitations),
        "",
    ]
    return "\n".join(lines)
