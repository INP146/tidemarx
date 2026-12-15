import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { homePaths } from "./paths";
import { renderLaunchdPlist, renderSystemdUnit, type Run, service, serviceManager, serviceName } from "./service";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "xf-svc-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** 记下执行的命令；loaded 模拟 launchd 里有没有这个服务。 */
function fakeRun(opts: { linger?: string; failLinger?: boolean; lingerAfterBootout?: number } = {}) {
  const calls: string[] = [];
  let loaded = false;
  let lingering = 0;
  const run: Run = (cmd, args) => {
    const line = [cmd, ...args].join(" ");
    calls.push(line);
    const ok = { status: 0, stdout: "", stderr: "" };
    if (cmd === "launchctl" && args[0] === "print") {
      if (lingering > 0) {
        lingering--;
        return ok;
      }
      return loaded ? ok : { status: 113, stdout: "", stderr: "not found" };
    }
    if (cmd === "launchctl" && args[0] === "bootstrap") {
      if (lingering > 0 || loaded) return { status: 5, stdout: "", stderr: "Bootstrap failed: 5: Input/output error" };
      loaded = true;
    }
    if (cmd === "launchctl" && args[0] === "bootout") {
      loaded = false;
      lingering = opts.lingerAfterBootout ?? 0;
    }
    if (cmd === "loginctl" && args[0] === "show-user") return { ...ok, stdout: `${opts.linger ?? "no"}\n` };
    if (cmd === "loginctl" && args[0] === "enable-linger" && opts.failLinger) return { status: 1, stdout: "", stderr: "Access denied" };
    return ok;
  };
  return { run, calls };
}

describe("serviceName", () => {
  it("is plain for the default home and hashed for any other", () => {
    expect(serviceName("/Users/a/.x-follower", "/Users/a/.x-follower")).toBe("x-follower");
    expect(serviceName("/tmp/try", "/Users/a/.x-follower")).toMatch(/^x-follower-[0-9a-f]{8}$/);
    expect(serviceName("/tmp/try", "/Users/a/.x-follower")).toBe(serviceName("/tmp/try", "/Users/a/.x-follower"));
  });
});

describe("rendering", () => {
  it("escapes paths in the launchd plist", () => {
    const plist = renderLaunchdPlist({ label: "x-follower", launcher: "/Users/a&b/.x-follower/bin/x-follower", log: "/l" });
    expect(plist).toContain("<string>/Users/a&amp;b/.x-follower/bin/x-follower</string>");
    expect(plist).toContain("<string>start</string>");
  });

  it("refuses paths systemd cannot express", () => {
    expect(renderSystemdUnit({ name: "x-follower", launcher: "/home/a/.x-follower/bin/x-follower", log: "/home/a/.x-follower/logs/server.log" })).toContain(
      "ExecStart=/home/a/.x-follower/bin/x-follower start",
    );
    expect(() => renderSystemdUnit({ name: "x", launcher: "/home/a b/bin/x-follower", log: "/l" })).toThrow(/空白/);
    expect(() => renderSystemdUnit({ name: "x", launcher: "/home/100%/bin/x-follower", log: "/l" })).toThrow(/%/);
  });
});

describe("launchd", () => {
  it("writes the agent and bootstraps it; restart and uninstall boot it out first", () => {
    const paths = homePaths(path.join(dir, "home"));
    const { run, calls } = fakeRun();
    const m = serviceManager(paths, { platform: "darwin", userHome: dir, uid: 501, run, defaultHome: paths.home });
    expect(m.installed()).toBe(false);
    m.install();
    expect(m.file).toBe(path.join(dir, "Library", "LaunchAgents", "x-follower.plist"));
    expect(fs.readFileSync(m.file, "utf8")).toContain(`<string>${paths.launcher}</string>`);
    expect(fs.existsSync(paths.logs)).toBe(true);
    expect(calls.filter((c) => !c.includes(" print "))).toEqual([`launchctl bootstrap gui/501 ${m.file}`]);

    calls.length = 0;
    m.restart();
    expect(calls.filter((c) => !c.includes(" print "))).toEqual(["launchctl bootout gui/501/x-follower", `launchctl bootstrap gui/501 ${m.file}`]);

    calls.length = 0;
    m.uninstall();
    expect(calls.filter((c) => !c.includes(" print "))).toEqual(["launchctl bootout gui/501/x-follower"]);
    expect(m.installed()).toBe(false);
  });

  it("waits until a booted-out agent is really gone before loading it again", () => {
    const paths = homePaths(path.join(dir, "home"));
    const { run, calls } = fakeRun({ lingerAfterBootout: 3 });
    const m = serviceManager(paths, { platform: "darwin", userHome: dir, uid: 501, run, defaultHome: paths.home });
    m.install();
    calls.length = 0;
    m.restart();
    // print（已加载）→ bootout → 三次 print 还在 → 一次 print 不见了 → bootstrap
    expect(calls).toEqual([
      "launchctl print gui/501/x-follower",
      "launchctl bootout gui/501/x-follower",
      ...Array(4).fill("launchctl print gui/501/x-follower"),
      `launchctl bootstrap gui/501 ${m.file}`,
    ]);
  });
});

describe("systemd", () => {
  it("writes the user unit, enables it and turns on linger", () => {
    const paths = homePaths(path.join(dir, "home"));
    const { run, calls } = fakeRun();
    const m = serviceManager(paths, { platform: "linux", userHome: dir, user: "alice", env: {}, run, defaultHome: "/other" });
    m.install();
    expect(m.file).toMatch(new RegExp(`${dir}/\\.config/systemd/user/x-follower-[0-9a-f]{8}\\.service$`));
    expect(calls).toEqual([
      "systemctl --user daemon-reload",
      `systemctl --user enable ${m.name}.service`,
      `systemctl --user restart ${m.name}.service`,
      "loginctl show-user alice --property=Linger --value",
      "loginctl enable-linger alice",
    ]);

    calls.length = 0;
    m.uninstall();
    expect(calls).toEqual([`systemctl --user disable --now ${m.name}.service`, "systemctl --user daemon-reload"]);
    expect(m.installed()).toBe(false);
  });

  it("does not touch linger when it is already on, and honours XDG_CONFIG_HOME", () => {
    const paths = homePaths(path.join(dir, "home"));
    const { run, calls } = fakeRun({ linger: "yes" });
    const m = serviceManager(paths, { platform: "linux", userHome: dir, user: "alice", env: { XDG_CONFIG_HOME: path.join(dir, "cfg") }, run });
    m.install();
    expect(m.file.startsWith(path.join(dir, "cfg", "systemd", "user"))).toBe(true);
    expect(calls).not.toContain("loginctl enable-linger alice");
  });
});

it("refuses to manage a service from a development checkout", async () => {
  expect(await service(homePaths(path.join(dir, "home")), "install")).toBe(1);
});
