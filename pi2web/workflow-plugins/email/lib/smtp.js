// The SMTP transport of an `email.smtp` credential (nodemailer).
import nodemailer from "nodemailer";

export function smtpTransport(data) {
  const port = Number(data.port) || (data.secure === false ? 587 : 465);
  return nodemailer.createTransport({
    host: String(data.host ?? ""),
    port,
    secure: data.secure !== false,
    ...(data.user ? { auth: { user: String(data.user), pass: String(data.password ?? "") } } : {}),
    tls: { rejectUnauthorized: data.allowUnauthorizedCerts !== true },
    connectionTimeout: 30_000,
    greetingTimeout: 30_000,
    socketTimeout: 120_000,
  });
}
