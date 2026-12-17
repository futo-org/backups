#!/usr/bin/env python3
import os
import sys

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi

CONTROLS = {
    getattr(Atspi.Role, name)
    for name in ("PUSH_BUTTON", "TOGGLE_BUTTON", "CHECK_BOX", "MENU_ITEM", "SLIDER", "ENTRY", "PASSWORD_TEXT", "SPIN_BUTTON", "SWITCH", "RADIO_BUTTON", "COMBO_BOX", "LINK")
    if hasattr(Atspi.Role, name)
}


def application():
    pid = int(os.environ.get("APP_PID", "0"))
    desktop = Atspi.get_desktop(0)
    for index in range(desktop.get_child_count()):
        child = desktop.get_child_at_index(index)
        if child is None:
            continue
        if child.get_process_id() == pid or child.get_name() in ("org.futo.Backups", "futo-backups"):
            return child
    sys.exit("futo-backups is not on the accessibility bus")


def showing(node):
    states = node.get_state_set()
    return states.contains(Atspi.StateType.SHOWING) and states.contains(Atspi.StateType.VISIBLE)


def labelled_by(node):
    texts = []
    for relation in node.get_relation_set():
        if relation.get_relation_type() != Atspi.RelationType.LABELLED_BY:
            continue
        for index in range(relation.get_n_targets()):
            target = relation.get_target(index)
            text = target.get_text_iface()
            texts.append(target.get_name() or (Atspi.Text.get_text(text, 0, -1) if text else ""))
    return " ".join(text for text in texts if text)


def inline_link_text(node, role):
    parent = node.get_parent()
    if role != Atspi.Role.LINK or parent is None or parent.get_role() != Atspi.Role.LABEL:
        return ""
    link = node.get_hyperlink()
    text = parent.get_text_iface()
    if link is None or text is None:
        return ""
    start, end = link.get_start_index(), link.get_end_index()
    return Atspi.Text.get_text(text, start, end) if end > start else ""


TEXT_INPUTS = {getattr(Atspi.Role, name) for name in ("TEXT", "ENTRY", "PASSWORD_TEXT") if hasattr(Atspi.Role, name)}
DESCRIBED = TEXT_INPUTS | {Atspi.Role.LABEL, Atspi.Role.LIST_ITEM}


def input_detail(node, role):
    if role not in DESCRIBED:
        return ""
    detail = ""
    if role in TEXT_INPUTS and node.get_state_set().contains(Atspi.StateType.INVALID_ENTRY):
        detail += " [invalid]"
    if role == Atspi.Role.LABEL and node.get_state_set().contains(Atspi.StateType.FOCUSED):
        detail += " [focused]"
    if role == Atspi.Role.LABEL and (text := node.get_text_iface()) and Atspi.Text.get_n_selections(text) > 0:
        detail += " [selected]"
    if description := node.get_description():
        detail += f" description={description!r}"
    return detail


def button_detail(node, role):
    if role != Atspi.Role.PUSH_BUTTON:
        return ""
    detail = ""
    if not node.get_state_set().contains(Atspi.StateType.SENSITIVE):
        detail += " [insensitive]"
    if description := node.get_description():
        detail += f" description={description!r}"
    return detail


def walk(node, depth, problems, lines):
    try:
        role = node.get_role()
        name = node.get_name() or ""
    except gi.repository.GLib.Error:
        return
    if not showing(node) and depth > 1:
        return
    detail = ""
    if role == Atspi.Role.PROGRESS_BAR:
        value = node.get_value_iface() if hasattr(node, "get_value_iface") else None
        if value is None:
            problems.append(f"progress bar without a value: {name!r}")
        else:
            detail = f" value={value.get_current_value()}"
    detail += input_detail(node, role)
    detail += button_detail(node, role)
    named = name
    if role in CONTROLS and not name.strip():
        named = labelled_by(node)
        if named:
            detail += f" labelled-by={named!r}"
        elif text := inline_link_text(node, role):
            named = text
            detail += f" link-text={text!r}"
    lines.append(f"{'  ' * depth}{node.get_role_name()} {name!r}{detail}")
    if role in CONTROLS and not named.strip():
        path = " > ".join(reversed(ancestors(node)))
        problems.append(f"unnamed {node.get_role_name()} at {path}")
    for index in range(node.get_child_count()):
        child = node.get_child_at_index(index)
        if child is not None:
            walk(child, depth + 1, problems, lines)


def ancestors(node):
    names = []
    current = node.get_parent()
    while current is not None and len(names) < 6:
        names.append(f"{current.get_role_name()} {current.get_name()!r}")
        current = current.get_parent()
    return names


def actionable(node):
    action = node.get_action_iface()
    return action is not None and action.get_n_actions() > 0


def find(node, name, needs_action=False):
    if node.get_name() == name and node.get_role() in CONTROLS and showing(node) and (not needs_action or actionable(node)):
        return node
    for index in range(node.get_child_count()):
        child = node.get_child_at_index(index)
        if child is not None and (found := find(child, name, needs_action)) is not None:
            return found
    return None


def press(name):
    target = find(application(), name, needs_action=True) or find(application(), name)
    if target is None:
        sys.exit(f"no visible control named {name!r}")
    action = target.get_action_iface()
    if action is None:
        sys.exit(f"{name!r} has no action")
    if not action.do_action(0):
        sys.exit(f"{name!r} did not accept its action")


def listen(path):
    def heard(event):
        with open(path, "a", encoding="utf-8") as out:
            out.write(f"{event.type} {event.any_data!r}\n")

    listener = Atspi.EventListener.new(heard)
    listener.register("object:announcement")
    Atspi.event_main()


def main():
    if len(sys.argv) == 3 and sys.argv[1] == "--press":
        press(sys.argv[2])
        return
    if len(sys.argv) == 3 and sys.argv[1] == "--absent":
        if find(application(), sys.argv[2]) is not None:
            sys.exit(f"a visible control is still named {sys.argv[2]!r}")
        return
    if len(sys.argv) == 3 and sys.argv[1] == "--listen":
        listen(sys.argv[2])
        return
    problems, lines = [], []
    walk(application(), 0, problems, lines)
    print("\n".join(lines))
    if problems:
        print("\nPROBLEMS", *problems, sep="\n")
        sys.exit(1)


main()
