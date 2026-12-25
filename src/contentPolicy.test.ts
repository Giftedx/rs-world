import { createHash } from "crypto";
import { readFileSync } from "fs";

const page = readFileSync("public/index.html", "utf8");
const policy = page.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)![1];

test("the page runs no text as code", () => {
    expect(policy).toContain("default-src 'none'");
    expect(policy).toMatch(/script-src 'self'\s*;/);
    expect(policy).not.toContain("unsafe");
    expect(page).not.toMatch(/<script>|<style|\son\w+=/);
});

// react-colorful puts its style in the page as text when the colour picker opens. The policy allows it by its hash.
test("the policy allows the style of the colour picker", () => {
    const picker = readFileSync(require.resolve("react-colorful"), "utf8");
    const style = picker.match(/innerHTML='((?:[^'\\]|\\')+)'/)![1].replace(/\\'/g, "'");
    expect(policy).toContain(`'sha256-${createHash("sha256").update(style).digest("base64")}'`);
});
