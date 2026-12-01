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
import { join } from "@std/path";
import { runDevCommand } from "../zen.ts";
import { spinner } from "./_utils.ts";

export async function run(args: string[]): Promise<void> {
  const parsed = parseArgs(args, {
    string: ["target", "tag", "registry", "namespace"],
    boolean: ["dry-run", "push"],
    default: { target: "local", tag: "latest" },
  });

  const cwd = Deno.cwd();
  const configPath = join(cwd, "zen.config.ts");
  const outputBin = join(cwd, "zenith-server");
  const dockerImage = `${parsed.registry ?? "registry.io/zenith"}:${parsed.tag}`;

  if (parsed["dry-run"]) {
    console.log(`\n🔍 Dry-run — Plan de despliegue (target: ${parsed.target})\n`);
    console.log(`   Config:     ${configPath}`);
    console.log(`   Entry:      .zenith/entry.ts (el proyecto: zen.config.ts, cloud/, plugins/)`);
    console.log(`   Output:     ${outputBin}`);
    console.log(`   Target:     ${parsed.target}`);
    if (parsed.target === "docker") console.log(`   Imagen:     ${dockerImage}`);
    console.log("\n   (--dry-run activo: no se ejecutó nada)");
    return;
  }

  console.log(`\n🚀 Zenith Deploy — Target: ${parsed.target.toUpperCase()}\n`);

  // ── Paso 1: Compilar binario ───────────────────────────────────────────────

  // The same binary as `zen compile`: the project, with cloud/ and plugins/ linked in.
  await runDevCommand("compile", ["--output", outputBin]);

  // ── Paso 2: Target-specific deployment ────────────────────────────────────

  if (parsed.target === "local") {
    console.log(`\n✅ Binario listo: ${outputBin}`);
    console.log(`   Ejecutar con: ./zenith-server`);
    return;
  }

  if (parsed.target === "docker") {
    const spin2 = spinner(`Construyendo imagen Docker ${dockerImage}...`);
    const dockerBuild = new Deno.Command("docker", {
      args: ["build", "-t", dockerImage, "-f", join(cwd, "Dockerfile"), cwd],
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
    const namespace = parsed.namespace ?? "zenith";
    const manifest = `
apiVersion: apps/v1
kind: Deployment
metadata:
  name: zenith-server
  namespace: ${namespace}
  labels:
    app: zenith
spec:
  replicas: 3
  selector:
    matchLabels: { app: zenith }
  template:
    metadata:
      labels: { app: zenith }
    spec:
      containers:
      - name: zenith
        image: ${dockerImage}
        ports:
        - containerPort: 1337
        env:
        - name: ZENITH_PORT
          value: "1337"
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
        # /healthz and /readyz answer without the Application-Id (.zenith/entry.ts); /readyz checks the database.
        livenessProbe:
          httpGet: { path: /healthz, port: 1337 }
          initialDelaySeconds: 15
          periodSeconds: 10
        readinessProbe:
          httpGet: { path: /readyz, port: 1337 }
          initialDelaySeconds: 10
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
    targetPort: 1337
  type: LoadBalancer
`.trim();

    const manifestPath = join(cwd, "k8s", "zenith-deploy.yaml");
    await Deno.mkdir(join(cwd, "k8s"), { recursive: true });
    await Deno.writeTextFile(manifestPath, manifest);
    console.log(`\n✅ Manifiesto Kubernetes generado: ${manifestPath}`);
    console.log(`   Aplicar con: kubectl apply -f ${manifestPath}`);
    return;
  }

  console.log(`❌ Target desconocido: ${parsed.target}. Usa: local | docker | k8s`);
}
