#!/usr/bin/env python3
"""
Attendee's Chrome sandbox profile (bots/web_bot_adapter/chrome_seccomp.json) predates the system calls that newer Docker/runc
use while starting a container (statx, the new mount calls, ...). Docker then fails with
"OCI runtime create failed ... statx ... function not implemented".

This writes a copy of the profile with ONLY those calls added, so the sandbox stays on (unlike seccomp=unconfined).
Run from the attendee folder:   python3 ../standup-bot/deploy/ubuntu/fix-seccomp.py
"""
import json, sys

SRC = "bots/web_bot_adapter/chrome_seccomp.json"
DST = "bots/web_bot_adapter/chrome_seccomp.server.json"
ADD = ["statx", "openat2", "faccessat2", "close_range", "fsopen", "fsconfig", "fsmount", "move_mount", "open_tree", "mount_setattr"]

profile = json.load(open(SRC))
have = {g["name"] for g in profile["syscalls"] if "name" in g}
added = [n for n in ADD if n not in have]
for n in added:
    profile["syscalls"].append({"name": n, "action": "SCMP_ACT_ALLOW", "args": []})
json.dump(profile, open(DST, "w"), indent=2)
print(f"wrote {DST}; added: {', '.join(added) or 'nothing (already present)'}")
