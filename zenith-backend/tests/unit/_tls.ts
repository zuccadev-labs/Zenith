/** A certificate for `mail.example.test`, signed by itself, from the `openssl` CLI. Null without it. */
export async function testCertificate(): Promise<{ cert: string; key: string } | null> {
  const dir = await Deno.makeTempDir();
  try {
    const out = await new Deno.Command("openssl", {
      // deno-fmt-ignore
      args: ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2",
        "-subj", "/CN=mail.example.test", "-addext", "subjectAltName=DNS:mail.example.test",
        "-keyout", `${dir}/k.pem`, "-out", `${dir}/c.pem`],
      stderr: "null",
    }).output();
    if (!out.success) return null;
    return {
      cert: await Deno.readTextFile(`${dir}/c.pem`),
      key: await Deno.readTextFile(`${dir}/k.pem`),
    };
  } catch {
    return null;
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}
