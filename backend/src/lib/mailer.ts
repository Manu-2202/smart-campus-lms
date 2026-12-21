import nodemailer from "nodemailer";
import { env } from "../env.js";

export interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType?: string;
}

export function mailProvider(): "smtp" | "resend" | "none" {
  if (env.RESEND_API_KEY) return "resend";
  if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS) return "smtp";
  return "none";
}

export async function sendMail(
  to: string,
  subject: string,
  html: string,
  attachments: MailAttachment[] = []
): Promise<"sent" | "skipped"> {
  const provider = mailProvider();

  if (provider === "smtp") {
    const transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE === "true" || env.SMTP_PORT === 465,
      auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
    });
    await transporter.sendMail({
      from: env.MAIL_FROM && !env.MAIL_FROM.includes("example.com") ? env.MAIL_FROM : env.SMTP_USER,
      to,
      subject,
      html,
      attachments: attachments.map(a => ({ filename: a.filename, content: a.content, contentType: a.contentType })),
    });
    return "sent";
  }

  if (provider === "resend") {
    const from = env.MAIL_FROM && !env.MAIL_FROM.includes("example.com")
      ? env.MAIL_FROM
      : "Smart Campus <onboarding@resend.dev>";
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from,
        to: [to],
        subject,
        html,
        ...(attachments.length
          ? { attachments: attachments.map(a => ({ filename: a.filename, content: a.content.toString("base64") })) }
          : {}),
      }),
    });
    if (!r.ok) throw new Error(`Resend ${r.status}: ${await r.text()}`);
    return "sent";
  }

  console.log(`[mail:dev-skipped] to=${to} subject=${subject}`);
  return "skipped";
}
