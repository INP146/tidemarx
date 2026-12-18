import { describe, expect, it } from "vitest";
import { browserOpener, localUrl } from "./setup";

describe("browserOpener", () => {
  const has = () => true;
  it("opens on a Mac at the desk", () => {
    expect(browserOpener({}, "darwin", has)).toBe("open");
  });

  it("only gives the address over SSH", () => {
    expect(browserOpener({ SSH_CONNECTION: "10.0.0.2 50000 10.0.0.1 22" }, "darwin", has)).toBeUndefined();
    expect(browserOpener({ SSH_TTY: "/dev/pts/0", DISPLAY: ":0" }, "linux", has)).toBeUndefined();
  });

  it("needs a graphical session and xdg-open on Linux", () => {
    expect(browserOpener({}, "linux", has)).toBeUndefined();
    expect(browserOpener({ WAYLAND_DISPLAY: "wayland-0" }, "linux", has)).toBe("xdg-open");
    expect(browserOpener({ DISPLAY: ":0" }, "linux", () => false)).toBeUndefined();
  });
});

describe("localUrl", () => {
  it("points wildcard listeners at loopback", () => {
    expect(localUrl("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
    expect(localUrl("http://0.0.0.0:8787")).toBe("http://127.0.0.1:8787");
    expect(localUrl("http://[::]:9000")).toBe("http://127.0.0.1:9000");
  });
});
