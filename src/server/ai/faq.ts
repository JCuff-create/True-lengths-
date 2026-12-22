import type { CustomerKnowledge } from './knowledge';

export type FaqReply = { text: string; suggestions: string[]; cacheable: boolean };

const SUGGESTIONS = {
  customer: ['What services do you offer?', 'How do I book an appointment?', 'Where can I see my appointments?'],
};

function normalize(prompt: string) {
  return prompt.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function money(price: number) {
  return `$${price.toFixed(price % 1 ? 2 : 0)}`;
}

function listServices(knowledge: CustomerKnowledge) {
  if (!knowledge.services.length) return 'The verified service catalog is unavailable right now. Open Home or Book to view current services.';
  return knowledge.services.map((service) => {
    const duration = service.durationMinutes ? `, ${service.durationMinutes} min` : '';
    return `${service.name} (${service.category}): ${money(service.price)}${duration}`;
  }).join('; ');
}

function listStylists(knowledge: CustomerKnowledge) {
  if (!knowledge.stylists.length) return 'The published stylist directory is unavailable right now. Open Book to see who can be scheduled.';
  return knowledge.stylists.map((stylist) => {
    const specialties = stylist.specialties.length ? ` specializing in ${stylist.specialties.join(', ')}` : '';
    return `${stylist.name}, ${stylist.roleTitle}${specialties}`;
  }).join('; ');
}

function listHours(knowledge: CustomerKnowledge) {
  const rows = knowledge.stylists.filter((stylist) => stylist.hours.length)
    .map((stylist) => `${stylist.name}: ${stylist.hours.join(', ')}`);
  if (!rows.length) return knowledge.hoursNote;
  return `${knowledge.hoursNote} ${rows.join(' | ')}`;
}

function listAppointments(knowledge: CustomerKnowledge) {
  if (!knowledge.appointments.length) return 'No appointments are recorded for your account in this salon. You can book from the Book screen.';
  return knowledge.appointments.map((item) => `${item.date} ${item.time}: ${item.serviceName} with ${item.stylistName || 'your stylist'} (${item.status || 'status unavailable'})`).join('; ');
}

export function answerCustomerFaq(prompt: string, knowledge: CustomerKnowledge): FaqReply | null {
  const text = normalize(prompt);
  if (!text) return null;
  const reply = (body: string, cacheable: boolean): FaqReply => ({
    text: body,
    suggestions: SUGGESTIONS.customer,
    cacheable,
  });

  if (/\b(my appointment|my appointments|my booking|my bookings)\b/.test(text) || /\bwhen is my\b/.test(text)) {
    return reply(`Here are the appointments stored for your account: ${listAppointments(knowledge)}`, false);
  }
  if (/\b(price|prices|pricing|cost|how much)\b/.test(text) || /\b(service|services|menu|offer)\b/.test(text)) {
    return reply(`${knowledge.salonName} verified services and prices: ${listServices(knowledge)}.`, true);
  }
  if (/\b(hour|hours|open|close|closing|opening)\b/.test(text)) {
    return reply(listHours(knowledge), true);
  }
  if (/\b(stylist|stylists|barber|recommend)\b/.test(text)) {
    return reply(`Published stylists for ${knowledge.salonName}: ${listStylists(knowledge)}. Choose a stylist in Book to see current openings. I cannot invent availability.`, true);
  }
  if (/\b(book|booking|schedule|reserve)\b/.test(text)) {
    return reply('To book, open Book, choose a service, stylist, date, and an available time, then confirm. Availability is shown only for open slots in that flow. I cannot invent openings.', true);
  }
  if (/\b(where|navigate|navigation|find|loyalty|gallery|home|account)\b/.test(text)) {
    return reply('Use Home for the salon overview, Book to schedule, My Appointments to review your visits, Gallery for looks, Loyalty for rewards, and Assistant for questions. Account details are in your profile menu.', true);
  }
  return null;
}

export function isCacheableCustomerPrompt(prompt: string) {
  const text = normalize(prompt);
  return !/\b(my appointment|my appointments|my booking|my bookings|my account|password|card|payment)\b/.test(text);
}
