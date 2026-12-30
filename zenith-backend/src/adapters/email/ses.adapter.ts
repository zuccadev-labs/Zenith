/**
 * @module @zenith/adapters/email/ses
 *
 * Amazon SES (v2 API) as Zenith's mail adapter: account e-mails (password reset, verification, notices) and
 * `Zen.Cloud.sendEmail`. Credentials come from the AWS SDK's default chain (`AWS_ACCESS_KEY_ID` and
 * `AWS_SECRET_ACCESS_KEY` in the environment, or the instance role): never from the config file. Give the IAM user
 * only `ses:SendEmail` on the domain identity, with `ses:FromAddress` fixed to the sender.
 */
import { asRequest } from "../../core/context.ts";
import type { EmailAdapter, EmailOptions } from "./types.ts";

export interface SesAdapterOptions {
  /** e.g. `eu-west-1`: the region where the domain identity is verified. */
  readonly region: string;
  /** e.g. `Zucca <no-reply@zucca.dev>`: an address of the verified identity. */
  readonly from: string;
  readonly replyTo?: string;
  /** Configuration set (bounces and complaints), optional. */
  readonly configurationSet?: string;
  /** Injected for tests: sends one message. Defaults to SESv2 `SendEmail`. */
  readonly send?: (input: SesMessage) => Promise<void>;
}

/** What one `SendEmail` carries. */
export interface SesMessage {
  from: string;
  to: string;
  replyTo?: string;
  subject: string;
  text?: string;
  html?: string;
  configurationSet?: string;
}

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

/** A plain, accessible message with one button (the link also in text, for clients without HTML). */
function linkMail(
  o: { app: string; title: string; intro: string; button: string; link: string; after: string },
) {
  const text = `${o.intro}\n\n${o.link}\n\n${o.after}\n\n— ${o.app}`;
  const html =
    `<!doctype html><html lang="es"><body style="font-family:system-ui,sans-serif;line-height:1.5;color:#111">
<h1 style="font-size:20px">${esc(o.title)}</h1><p>${esc(o.intro)}</p>
<p><a href="${
      esc(o.link)
    }" style="display:inline-block;padding:10px 16px;background:#111;color:#fff;text-decoration:none;border-radius:6px">${
      esc(o.button)
    }</a></p>
<p style="font-size:13px;color:#555">${esc(o.after)}</p><p style="font-size:13px;color:#555">— ${
      esc(o.app)
    }</p>
</body></html>`;
  return { text, html };
}

export function createSesAdapter(options: SesAdapterOptions): EmailAdapter {
  let send = options.send;
  const sendOne = async (m: SesMessage) => {
    if (!send) {
      const { SESv2Client, SendEmailCommand } = await asRequest(() =>
        import("@aws-sdk/client-sesv2")
      );
      const client = new SESv2Client({ region: options.region });
      send = async (msg) => {
        await client.send(
          new SendEmailCommand({
            FromEmailAddress: msg.from,
            Destination: { ToAddresses: [msg.to] },
            ...(msg.replyTo ? { ReplyToAddresses: [msg.replyTo] } : {}),
            ...(msg.configurationSet ? { ConfigurationSetName: msg.configurationSet } : {}),
            Content: {
              Simple: {
                Subject: { Data: msg.subject, Charset: "UTF-8" },
                Body: {
                  ...(msg.text ? { Text: { Data: msg.text, Charset: "UTF-8" } } : {}),
                  ...(msg.html ? { Html: { Data: msg.html, Charset: "UTF-8" } } : {}),
                },
              },
            },
          }),
        );
      };
    }
    await send(m);
  };
  const base = (to: string) => ({
    from: options.from,
    to,
    ...(options.replyTo ? { replyTo: options.replyTo } : {}),
    ...(options.configurationSet ? { configurationSet: options.configurationSet } : {}),
  });

  return {
    sendMail: async (m: EmailOptions) => {
      await sendOne({
        ...base(m.to),
        ...(m.from ? { from: m.from } : {}),
        ...(m.replyTo ? { replyTo: m.replyTo } : {}),
        subject: m.subject,
        ...(m.text ? { text: m.text } : {}),
        ...(m.html ? { html: m.html } : {}),
      });
    },
    sendPasswordResetEmail: async ({ appName, link, user }) => {
      const body = linkMail({
        app: appName,
        title: "Restablecer la contraseña",
        intro: `Alguien ha pedido restablecer la contraseña de ${user.email} en ${appName}.`,
        button: "Elegir una contraseña nueva",
        link,
        after:
          "El enlace caduca en 15 minutos y sirve una sola vez. Si no lo has pedido tú, ignora este correo.",
      });
      await sendOne({
        ...base(user.email),
        subject: `${appName}: restablecer la contraseña`,
        ...body,
      });
    },
    sendVerificationEmail: async ({ appName, link, user }) => {
      const body = linkMail({
        app: appName,
        title: "Confirma tu correo",
        intro: `Confirma que ${user.email} es tu correo en ${appName}.`,
        button: "Confirmar el correo",
        link,
        after: "El enlace caduca en 24 horas. Si no has creado una cuenta, ignora este correo.",
      });
      await sendOne({ ...base(user.email), subject: `${appName}: confirma tu correo`, ...body });
    },
  };
}
