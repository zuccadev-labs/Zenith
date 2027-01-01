/**
 * zen deploy — Empaqueta y despliega el binario Zenith.
 *
 * Modos:
 *   zen deploy            → compila + despliega al target configurado en zen.config.ts
 *   zen deploy --target k8s   → genera manifiestos Kubernetes
 *   zen deploy --target docker → construye imagen Docker y la publica
 *   zen deploy --dry-run  → muestra el plan sin ejecutar
 */
import { parseArgs } from "@std/cli/parse-args";
import { join, resolve } from "@std/path";
import { spinner } from "./_utils.ts";

/**
 * How `zen deploy` runs `zen compile`. zen.ts hands it over at load (setDevRunner): importing zen.ts from here closed
 * an import cycle through its top-level `await main()`, and `zen deploy` hung even with --help (Z34).
 */
type DevRunner = (name: "init" | "dev" | "compile", args: string[]) => Promise<void>;
let devRunner: DevRunner | undefined;
export const setDevRunner = (r: DevRunner): void => {
  devRunner = r;
};
const runDevCommand: DevRunner = async (name, args) => {
  // Entered through mod.ts, zen.ts is not loaded yet: loading it now is safe (it is not mid-evaluation) and sets it.
  if (!devRunner) await import("../zen.ts");
  if (!devRunner) throw new Error("zen deploy: the zen compile runner is not set.");
  return await devRunner(name, args);
};

export const HELP = `zen deploy — compila el proyecto y lo despliega

  zen deploy [--target local|docker|k8s] [opciones]

  --target <t>        local (por defecto), docker (imagen) o k8s (manifiestos)
  --output <ruta>     dónde dejar el binario (por defecto ./zenith-server)
  --include <ruta>    archivo o carpeta que el binario lleva dentro (se repite; ver zen compile)
  --tag <tag>         etiqueta de la imagen (por defecto latest)
  --registry <r>      repositorio de la imagen (docker)
  --dockerfile <f>    Dockerfile (por defecto ./Dockerfile)
  --context <dir>     contexto de docker build (por defecto el proyecto)
  --push              sube la imagen tras construirla (docker)
  --namespace <ns>    namespace de los manifiestos (k8s)
  --dry-run           muestra el plan sin ejecutar nada
  -h, --help          esta ayuda`;

/** The manifest of `--target k8s`. */
export const manifestOf = (namespace: string, image: string): string =>
  `
apiVersion: apps/v1
kind: Deployment
metadata:
  name: zenith-server
  namespace: ${namespace}
  labels:
    app: zenith
spec:
  # One: the uploaded files are in the pod's own disk. More replicas need them shared.
  replicas: 1
  selector:
    matchLabels: { app: zenith }
  template:
    metadata:
      labels: { app: zenith }
    spec:
      containers:
      - name: zenith
        image: ${image}
        ports:
        - containerPort: 1409
        env:
        - name: ZENITH_PORT
          value: "1409"
        - name: ZENITH_APP_ID
          valueFrom:
            secretKeyRef: { name: zenith-secrets, key: app-id }
        - name: ZENITH_MASTER_KEY
          valueFrom:
            secretKeyRef: { name: zenith-secrets, key: master-key }
        - name: ZENITH_DATABASE_URI
          valueFrom:
            secretKeyRef: { name: zenith-secrets, key: database-uri }
        resources:
          requests: { cpu: "500m", memory: "512Mi" }
          limits:   { cpu: "2",    memory: "2Gi"  }
        # One hour: the migrations of an engine update run before it listens. Until it passes, liveness waits.
        startupProbe:
          httpGet: { path: /healthz, port: 1409 }
          failureThreshold: 720
          periodSeconds: 5
        # /healthz and /readyz answer without the Application-Id (.zenith/entry.ts); /readyz checks the database.
        livenessProbe:
          httpGet: { path: /healthz, port: 1409 }
          periodSeconds: 10
        readinessProbe:
          httpGet: { path: /readyz, port: 1409 }
          periodSeconds: 5
          timeoutSeconds: 3
---
apiVersion: v1
kind: Service
metadata:
  name: zenith-service
  namespace: ${namespace}
spec:
  selector: { app: zenith }
  ports:
  - port: 80
    targetPort: 1409
  # Inside the cluster only: plain HTTP. An Ingress with a certificate publishes it.
  type: ClusterIP
`.trim();

export async function run(args: string[]): Promise<void> {
  const parsed = parseArgs(args, {
    string: [
      "target",
      "tag",
      "registry",
      "namespace",
      "output",
      "dockerfile",
      "context",
      "include",
    ],
    collect: ["include"],
    boolean: ["dry-run", "push", "help"],
    alias: { h: "help" },
    default: { target: "local", tag: "latest" },
  });
  if (parsed.help) {
    console.log(HELP);
    return;
  }

  if (!["local", "docker", "k8s"].includes(parsed.target)) {
    throw new Error(`Target desconocido: ${parsed.target}. Usa: local | docker | k8s`);
  }

  const cwd = Deno.cwd();
  const configPath = join(cwd, "zen.config.ts");
  const outputBin = resolve(cwd, parsed.output ?? "zenith-server");
  const dockerfile = resolve(cwd, parsed.dockerfile ?? "Dockerfile");
  const context = resolve(cwd, parsed.context ?? ".");
  const dockerImage = `${parsed.registry ?? "registry.io/zenith"}:${parsed.tag}`;

  if (parsed["dry-run"]) {
    console.log(`\n🔍 Dry-run — Plan de despliegue (target: ${parsed.target})\n`);
    console.log(`   Config:     ${configPath}`);
    console.log(`   Entry:      .zenith/entry.ts (el proyecto: zen.config.ts, cloud/, plugins/)`);
    console.log(`   Output:     ${outputBin}`);
    console.log(`   Target:     ${parsed.target}`);
    if (parsed.target === "docker") {
      console.log(`   Imagen:     ${dockerImage}`);
      console.log(`   Dockerfile: ${dockerfile}`);
      console.log(`   Contexto:   ${context}`);
    }
    console.log("\n   (--dry-run activo: no se ejecutó nada)");
    return;
  }

  console.log(`\n🚀 Zenith Deploy — Target: ${parsed.target.toUpperCase()}\n`);

  // ── Paso 1: Compilar binario ───────────────────────────────────────────────

  // The same binary as `zen compile`: the project, with cloud/ and plugins/ linked in.
  await runDevCommand("compile", [
    "--output",
    outputBin,
    ...parsed.include.flatMap((path) => ["--include", path]),
  ]);

  // ── Paso 2: Target-specific deployment ────────────────────────────────────

  if (parsed.target === "local") {
    console.log(`\n✅ Binario listo: ${outputBin}`);
    console.log(`   Ejecutar con: ${outputBin}`);
    return;
  }

  if (parsed.target === "docker") {
    const spin2 = spinner(`Construyendo imagen Docker ${dockerImage}...`);
    const dockerBuild = new Deno.Command("docker", {
      args: ["build", "-t", dockerImage, "-f", dockerfile, context],
      stdout: "inherit",
      stderr: "inherit",
    });
    const buildResult = await dockerBuild.output();
    spin2.stop(buildResult.success);

    if (!buildResult.success) throw new Error("Docker build fallido.");

    if (parsed.push) {
      const spin3 = spinner(`Publicando ${dockerImage}...`);
      const pushResult = await new Deno.Command("docker", {
        args: ["push", dockerImage],
        stdout: "inherit",
        stderr: "inherit",
      }).output();
      spin3.stop(pushResult.success);
      if (!pushResult.success) throw new Error(`docker push de ${dockerImage} fallido.`);
    }

    console.log(`\n✅ Imagen lista: ${dockerImage}`);
    return;
  }

  if (parsed.target === "k8s") {
    const manifest = manifestOf(parsed.namespace ?? "zenith", dockerImage);

    const manifestPath = join(cwd, "k8s", "zenith-deploy.yaml");
    await Deno.mkdir(join(cwd, "k8s"), { recursive: true });
    await Deno.writeTextFile(manifestPath, manifest);
    console.log(`\n✅ Manifiesto Kubernetes generado: ${manifestPath}`);
    console.log(
      "   Una réplica y sin salida a internet. Antes de aplicarlo faltan el secret, el Ingress con TLS, el " +
        "volumen de los archivos y engine-auth («El comando zen» en la documentación).",
    );
    console.log(`   Aplicar con: kubectl apply -f ${manifestPath}`);
    return;
  }
}
