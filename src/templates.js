// Message-template generation.
//
// IMPORTANT: this module only *generates text*. It sends nothing — there is
// no email, SMS, or WhatsApp integration anywhere in this project. The owner
// reviews the generated text and sends it themselves through whatever
// channel they already use.

export const TEMPLATE_TYPES = ["initial", "followup", "reminder"];
export const CHANNELS = ["whatsapp", "email", "sms"];

function firstName(name) {
  return (name ?? "").trim().split(/\s+/)[0] || "there";
}

/**
 * Build a ready-to-review message for a lead.
 *
 * @param {object} lead  Lead record (name, businessName, interest, ...).
 * @param {object} [opts]
 * @param {string} [opts.type]           initial | followup | reminder
 * @param {string} [opts.channel]        whatsapp | email | sms
 * @param {string} [opts.senderName]     Who is sending (placeholder if omitted).
 * @param {string} [opts.senderBusiness] Sender's business (placeholder if omitted).
 * @returns {{type: string, channel: string, subject: string|null, body: string, note: string}}
 */
export function generateMessage(lead, opts = {}) {
  const type = TEMPLATE_TYPES.includes(opts.type) ? opts.type : "initial";
  const channel = CHANNELS.includes(opts.channel) ? opts.channel : "whatsapp";
  const senderName = opts.senderName?.trim() || "[Your Name]";
  const senderBusiness = opts.senderBusiness?.trim() || "[Your Business]";
  const greetingName = firstName(lead.name);
  const interest = lead.interest?.trim() || "your enquiry";
  const business = lead.businessName?.trim();

  let subject = null;
  let lines;

  if (type === "initial") {
    subject = `Thanks for your enquiry${business ? ` — ${business}` : ""}`;
    lines = [
      `Hi ${greetingName}, thanks for getting in touch${business ? ` about ${business}` : ""}.`,
      `You mentioned: ${interest}. Happy to explain options and pricing — would a short call today or tomorrow suit you?`,
      `— ${senderName}, ${senderBusiness}`,
    ];
  } else if (type === "followup") {
    subject = `Following up on ${interest}`;
    lines = [
      `Hi ${greetingName}, just following up on ${interest}.`,
      "Would you like me to share the details here, or is a quick call easier?",
      `— ${senderName}, ${senderBusiness}`,
    ];
  } else {
    // reminder
    subject = `Quick reminder — ${interest}`;
    lines = [
      `Hi ${greetingName}, a quick reminder about ${interest}.`,
      "No rush at all — reply whenever it suits you and we can take it from there.",
      `— ${senderName}, ${senderBusiness}`,
    ];
  }

  // SMS stays short: single paragraph, no subject.
  const body = channel === "sms" ? lines.join(" ") : lines.join("\n\n");
  if (channel !== "email") subject = null;

  return {
    type,
    channel,
    subject,
    body,
    note: "Generated text only — nothing has been sent. Review and send it yourself.",
  };
}
