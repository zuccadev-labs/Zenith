/**
 * @cli zenith plugin <subcommand>
 *
 * Subcomandos:
 *   zenith plugin keygen <author-id>
 *     Genera un par híbrido (ML-DSA-65 y Ed25519; --alg=ed25519, solo Ed25519) y lo guarda en ~/.zenith/keys/<author-id>.{pub,priv}
 *
 *   zenith plugin sign <plugin-file>
 *     Firma el plugin y produce <plugin-file>.manifest.json
 *     (lee la private key de ~/.zenith/keys/<author-id>.priv o ZENITH_PLUGIN_KEY env)
 *
 *   zenith plugin verify <plugin-file>
 *     Verifica la firma contra el trust store local
 *
 *   zenith plugin trust <keyId> <publicKeyB64>
 *     Agrega una clave pública al trust store del proyecto
 *
 *   zenith plugin revoke <keyId> [--reason="..."]
 *     Marca una clave como revocada
 *
 *   zenith plugin list
 *     Lista las claves confiadas y revocadas
 */

import { secretArg } from "./_utils.ts";
import {
  addKey,
  algOf,
  buildKeyId,
  buildPluginArtifact,
  findKey,
  generateHybrid,
  generateKeyPair,
  HYBRID_ALG,
  loadMergedTrustStore,
  loadTrustStore,
  parseManifest,
  type PluginPermission,
  projectTrustPath,
  publicKeyFromPrivate,
  removeKey,
  revokeKey,
  saveTrustStore,
  sha256OfFile,
  signPlugin,
  validatePublicKey,
  verifyPlugin,
} from "@zuccadev-labs/zenith/plugin-signing";

// ── helpers ────────────────────────────────────────────────────────────────

const KEYS_DIR = `${Deno.env.get("HOME") || Deno.env.get("USERPROFILE") || "/tmp"}/.zenith/keys`;

function die(msg: string, code = 1): never {
  console.error(`[zenith plugin] \u274c ${msg}`);
  Deno.exit(code);
}

function printOk(msg: string) {
  console.log(`[zenith plugin] \u2705 ${msg}`);
}

async function ensureKeysDir(): Promise<string> {
  await Deno.mkdir(KEYS_DIR, { recursive: true });
  return KEYS_DIR;
}

function parseFlags(args: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of args) {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
    if (m) out[m[1]] = m[2] ?? "true";
  }
  return out;
}

export const HELP = `zenith plugin \u2014 firma de plugins, también frente a ordenadores cuánticos

Subcomandos:
  keygen <author-id>                  Genera un par en ~/.zenith/keys/: híbrido (ML-DSA-65 y Ed25519), o con
                                      --alg=ed25519 uno solo de Ed25519
  sign   <plugin-file>                Firma el plugin y crea .manifest.json
  verify <plugin-file>                Verifica la firma contra trust store
  trust  <keyId> <publicKeyB64>       Agrega clave al trust store del proyecto
  revoke <keyId> --reason="..."       Revoca una clave
  list                                Lista claves del trust store merged
  help                                Muestra este mensaje
`;

// ── keygen ──────────────────────────────────────────────────────────────────

async function cmdKeygen(args: string[]): Promise<void> {
  const authorId = args[0];
  if (!authorId) die("Falta <author-id>");
  if (!/^[a-z0-9-]+$/.test(authorId)) {
    die(`author-id inv\u00e1lido: "${authorId}" (lowercase alphanumeric + hyphens)`);
  }

  const { alg = HYBRID_ALG } = parseFlags(args.slice(1));
  if (alg !== HYBRID_ALG && alg !== "ed25519") {
    die(`--alg: ${HYBRID_ALG} (por defecto) o ed25519`);
  }
  const kp = await (alg === HYBRID_ALG ? generateHybrid() : generateKeyPair());
  const keyId = buildKeyId(authorId, kp.publicKey);

  const dir = await ensureKeysDir();
  const pubPath = `${dir}/${authorId}.pub`;
  const privPath = `${dir}/${authorId}.priv`;

  await writePrivateKeyFile(
    privPath,
    `# Zenith private key (${alg})\n# keyId: ${keyId}\n# KEEP SECRET \u2014 do not commit\n${kp.privateKey}\n`,
  );
  await Deno.writeTextFile(
    pubPath,
    `# Zenith public key\n# keyId: ${keyId}\n# alg: ${algOf(kp.publicKey)}\n${kp.publicKey}\n`,
  );

  printOk(`Par de claves generado:`);
  console.log(`  keyId:    ${keyId}`);
  console.log(`  p\u00fablica:  ${pubPath}`);
  console.log(`  privada: ${privPath}  (permisos 600)`);
  console.log(`\n  Para que un operador conf\u00ede en esta clave, debe ejecutar:`);
  console.log(`    zenith plugin trust ${keyId} ${kp.publicKey}`);
}

/**
 * Writes a private key readable only by its owner: the file is created with mode 0600 (never world-readable, not even
 * for a moment) and must not exist already. On Unix a file that does not end up 0600 is removed and is an error.
 */
export async function writePrivateKeyFile(path: string, content: string): Promise<void> {
  try {
    await Deno.writeTextFile(path, content, { mode: 0o600, createNew: true });
  } catch (e) {
    if (e instanceof Deno.errors.AlreadyExists) {
      throw new Error(
        `${path} ya existe: no se sobrescribe una clave privada. B\u00f3rrala o usa otro <author-id>.`,
      );
    }
    throw e;
  }
  if (Deno.build.os === "windows") return;
  try {
    await Deno.chmod(path, 0o600); // the umask cannot widen it, but make it exact
    const mode = (await Deno.stat(path)).mode;
    if (mode === null || (mode & 0o077) !== 0) throw new Error(`permisos ${mode?.toString(8)}`);
  } catch (e) {
    await Deno.remove(path).catch(() => {});
    throw new Error(
      `No se pudo dejar ${path} con permisos 600 (${(e as Error).message}); se borr\u00f3.`,
    );
  }
}

// ── sign ────────────────────────────────────────────────────────────────────

async function readPrivateKey(authorId: string, flags: Record<string, string>): Promise<string> {
  // Prioridad: --key=<base64> > ZENITH_PLUGIN_KEY env > ~/.zenith/keys/<author>.priv
  const fromFlag = await secretArg("key", flags.key === "true" ? undefined : flags.key);
  if (fromFlag) return fromFlag;
  const envKey = Deno.env.get("ZENITH_PLUGIN_KEY");
  if (envKey) return envKey;
  const privPath = `${KEYS_DIR}/${authorId}.priv`;
  try {
    const content = await Deno.readTextFile(privPath);
    // Skip comentarios (#) y líneas vacías
    const b64 = content.split("\n").filter((l) => l && !l.startsWith("#")).join("").trim();
    return b64;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) {
      die(`No se encontr\u00f3 la clave privada. Prob\u00e1:
  zenith plugin keygen ${authorId}
  export ZENITH_PLUGIN_KEY=<base64>
  zenith plugin sign <archivo> --author=${authorId} --key=-   (la lee de la entrada est\u00e1ndar)`);
    }
    throw e;
  }
}

async function cmdSign(args: string[]): Promise<void> {
  const pluginFile = args[0];
  if (!pluginFile) die("Falta <plugin-file>");
  const flags = parseFlags(args.slice(1));
  const authorId = flags.author || flags.a;
  if (!authorId) die("Falta --author=<author-id>");

  const { sha256, size } = await sha256OfFile(pluginFile);
  const name = pluginFile.split("/").pop()?.split("\\").pop() ?? pluginFile;
  const version = flags.version || flags.v || "0.0.0";
  const versionStr = Array.isArray(version) ? version[0] : version;

  const permissionsStr = flags.permissions || flags.p || "data:read";
  const permissions = permissionsStr.split(",").map((p) => p.trim()) as PluginPermission[];

  const privB64 = await readPrivateKey(authorId, flags);
  // The keyId comes from the public key, derived from the private one: --key and ZENITH_PLUGIN_KEY need
  // no .pub file (before, sign always read ~/.zenith/keys/<author>.pub and failed without it).
  let pubB64: string;
  try {
    pubB64 = await publicKeyFromPrivate(privB64);
  } catch (e) {
    die(
      `La clave privada no es válida (la que escribe zenith plugin keygen, o Ed25519 PKCS8 en base64): ${
        (e as Error).message
      }`,
    );
  }
  const keyId = buildKeyId(authorId, pubB64);

  const artifact = buildPluginArtifact({
    name,
    version: versionStr,
    sha256,
    size,
    permissions,
    author: {
      id: authorId,
      keyId,
      ...(flags.contact ? { contact: flags.contact } : {}),
    },
  });

  const manifest = await signPlugin({
    artifact,
    privateKeyB64: privB64,
    authorId,
    keyId,
  });

  const manifestPath = `${pluginFile}.manifest.json`;
  await Deno.writeTextFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

  printOk(`Plugin firmado:`);
  console.log(`  manifest: ${manifestPath}`);
  console.log(`  keyId:    ${keyId}`);
  console.log(`  sha256:   ${sha256.substring(0, 16)}...`);
  console.log(`\n  \u26a0\ufe0f  Distribu\u00ed el .manifest.json junto con el plugin.`);
  console.log(`  El operador debe aprobar la clave:`);
  console.log(`    zenith plugin trust ${keyId} ${pubB64}`);
}

// ── verify ──────────────────────────────────────────────────────────────────

async function cmdVerify(args: string[]): Promise<void> {
  const pluginFile = args[0];
  if (!pluginFile) die("Falta <plugin-file>");
  const flags = parseFlags(args.slice(1));

  const manifestPath = flags.manifest || `${pluginFile}.manifest.json`;
  let manifestRaw: string;
  try {
    manifestRaw = await Deno.readTextFile(manifestPath);
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) {
      die(`No se encontr\u00f3 manifest en ${manifestPath}`);
    }
    throw e;
  }
  const manifest = parseManifest(manifestRaw);

  const trust = await loadMergedTrustStore();
  const result = await verifyPlugin({ pluginPath: pluginFile, manifest, trust });

  if (result.ok) {
    printOk(`Plugin v\u00e1lido:`);
    console.log(`  keyId:  ${result.keyId}`);
    console.log(`  author: ${result.author}`);
  } else {
    die(`Plugin INV\u00c1LIDO: ${result.reason}${result.detail ? ` (${result.detail})` : ""}`);
  }
}

// ── trust ───────────────────────────────────────────────────────────────────

async function cmdTrust(args: string[]): Promise<void> {
  const keyId = args[0];
  const publicKeyB64 = args[1];
  if (!keyId || !publicKeyB64) {
    die("Uso: zenith plugin trust <keyId> <publicKeyB64>");
  }
  if (!(await validatePublicKey(publicKeyB64))) {
    die(`publicKey inv\u00e1lida (ni híbrida ni Ed25519)`);
  }
  const flags = parseFlags(args.slice(2));
  const projectPath = projectTrustPath();

  // Only the project's own file changes: its other keys stay, the revoked ones too.
  const store = removeKey(await loadTrustStore(projectPath), keyId);
  await saveTrustStore(
    projectPath,
    addKey(store, {
      keyId,
      publicKey: publicKeyB64,
      alg: algOf(publicKeyB64),
      addedAt: new Date().toISOString(),
      addedBy: "user",
      ...(flags.label ? { label: flags.label } : {}),
    }),
  );
  printOk(`Clave ${keyId} agregada al trust store del proyecto (${projectPath})`);
}

// ── revoke ──────────────────────────────────────────────────────────────────

async function cmdRevoke(args: string[]): Promise<void> {
  const keyId = args[0];
  if (!keyId) die("Uso: zenith plugin revoke <keyId> [--reason='...']");
  const flags = parseFlags(args.slice(1));
  const reason = flags.reason || "Manually revoked";
  const projectPath = projectTrustPath();

  let store = await loadTrustStore(projectPath);
  if (!findKey(store, keyId)) {
    // Trusted by the global file: the project's wins, so the revocation is written there.
    const known = findKey(await loadMergedTrustStore(), keyId);
    if (!known) die(`La clave ${keyId} no est\u00e1 en el trust store.`);
    store = addKey(store, known!);
  }
  await saveTrustStore(projectPath, revokeKey(store, keyId, reason));
  printOk(`Clave ${keyId} revocada. Raz\u00f3n: ${reason}`);
}

// ── list ────────────────────────────────────────────────────────────────────

async function cmdList(): Promise<void> {
  const trust = await loadMergedTrustStore();
  if (trust.keys.length === 0) {
    console.log("[zenith plugin] No hay claves en el trust store.");
    return;
  }
  console.log("Claves confiadas:");
  for (const k of trust.keys) {
    const status = k.revokedAt ? `\u26d4 REVOCADA (${k.revokedAt})` : "\u2705 activa";
    const label = k.label || k.addedBy;
    console.log(`  ${k.keyId}  [${status}]  addedBy=${k.addedBy}  label=${label}`);
  }
}

// ── dispatcher ──────────────────────────────────────────────────────────────

export async function runPluginCommand(args: string[]): Promise<void> {
  const sub = args[0];
  const rest = args.slice(1);

  switch (sub) {
    case "keygen":
      await cmdKeygen(rest);
      break;
    case "sign":
      await cmdSign(rest);
      break;
    case "verify":
      await cmdVerify(rest);
      break;
    case "trust":
      await cmdTrust(rest);
      break;
    case "revoke":
      await cmdRevoke(rest);
      break;
    case "list":
      await cmdList();
      break;
    case "help":
    case undefined:
      console.log(HELP);
      break;
    default:
      die(`Subcomando desconocido: ${sub}\nEjecut\u00e1 'zenith plugin help' para ver opciones.`);
  }
}

/** Registry entry point (args after "plugin"). */
export const run = runPluginCommand;
