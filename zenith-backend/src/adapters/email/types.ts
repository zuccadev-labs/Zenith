/**
 * @module @zenith/adapters/email/types
 *
 * The interface Zenith sends e-mail through. Following the adapter architecture, a project can
 * plug in Mailgun, AWS SES, Resend or its own server such as Postal.
 */

/** A message for {@link EmailAdapter.sendMail}. */
export interface EmailOptions {
  /** Recipient address. */
  to: string;
  /** Subject line. */
  subject: string;
  /** Plain-text body. */
  text?: string;
  /** HTML body. */
  html?: string;
  /** Sender address (default: the adapter's `from`). */
  from?: string;
  /** Reply-To address. */
  replyTo?: string;
}

/**
 * Sends e-mail for the engine (password reset, verification) and for `Zen.Cloud.sendEmail`. Pass
 * one as `email.adapter` in the configuration, or use the built-in `ses`.
 */
export interface EmailAdapter {
  /**
   * Sends a message.
   */
  sendMail(options: EmailOptions): Promise<void>;

  /**
   * Sends the password reset e-mail with its `link`.
   */
  sendPasswordResetEmail(options: {
    appName: string;
    link: string;
    user: { username: string; email: string };
  }): Promise<void>;

  /**
   * Sends the e-mail verification message with its `link`.
   */
  sendVerificationEmail(options: {
    appName: string;
    link: string;
    user: { username: string; email: string };
  }): Promise<void>;
}
