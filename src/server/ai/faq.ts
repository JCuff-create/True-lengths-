import type { CustomerKnowledge } from './knowledge';

export type FaqIntent = 'appointments' | 'catalog' | 'hours' | 'stylists' | 'booking' | 'navigation';
export type FaqReply = { text: string; suggestions: string[]; cacheable: boolean; intent: FaqIntent };

const SUGGESTIONS = {
  customer: ['What services do you offer?', 'How do I book an appointment?', 'Where can I see my appointments?'],
};

const COMPLEX_OR_ADVICE = /\b(care|caring|moistur\w*|hydrat\w*|routine|humidity|protectant|prep|prepare|preparing|recommend\w*|advice|overnight|wash|oil|locs care|fit|fits|which salon service|how should|how can i protect|between appointments)\b/;
const SECOND_QUESTION = /\b(and|also|plus)\s+(how|what|when|which|where|who|why)\b/;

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

function matchedFaqIntents(text: string): FaqIntent[] {
  const intents: FaqIntent[] = [];
  const appointmentLookup = /\b(when is my (next )?appointment|what (are|is) my (upcoming )?(appointments?|bookings?)|show( me)? my (upcoming )?(appointments?|bookings?)|do i have (an |any )?(upcoming )?(appointments?|bookings?)|my upcoming appointments?)\b/.test(text)
    || /^(when is my appointment|what are my appointments|my appointments)$/.test(text);
  if (appointmentLookup) intents.push('appointments');

  const catalog = /\b(what services( and prices)?( do you (offer|have))?|services and prices|service menu|price list|what are your prices|how much (is|are|does|do)|what do you (offer|charge)|how much are)\b/.test(text);
  if (catalog) intents.push('catalog');

  const hours = /\b(what are your hours|what are the hours|when are you open|when do you (open|close)|what time do you (open|close)|opening hours|business hours|salon hours|prices and hours|hours and prices)\b/.test(text);
  if (hours) intents.push('hours');

  const stylists = /\b(which stylists?( should i book)?|who are (your |the )?stylists?|list (your |the )?stylists?|published stylists?|who can i book)\b/.test(text);
  if (stylists) intents.push('stylists');

  const booking = /\b(how do i book|how can i book|how to book|how do i schedule|booking instructions|how do i make an appointment)\b/.test(text);
  if (booking) intents.push('booking');

  const navigation = /\b(where (is|are|can i (see|find)|do i find) (my |the )?(loyalty|gallery|home|book|assistant|appointments?|account)|where can i see my appointments|how do i (open|find) (loyalty|gallery|home|book|assistant)|navigate to (loyalty|gallery|home|book))\b/.test(text);
  if (navigation) intents.push('navigation');

  return intents;
}

export function classifyCustomerFaqIntent(prompt: string): FaqIntent | null {
  const text = normalize(prompt);
  if (!text) return null;
  // Deterministic FAQ answers are reserved for clear, single-intent questions.
  // Advice, mixed salon topics, and pricing combined with care instructions go to the provider.
  if (COMPLEX_OR_ADVICE.test(text) || SECOND_QUESTION.test(text)) return null;
  const intents = matchedFaqIntents(text);
  return intents.length === 1 ? intents[0] : null;
}

export function answerCustomerFaq(prompt: string, knowledge: CustomerKnowledge): FaqReply | null {
  const intent = classifyCustomerFaqIntent(prompt);
  if (!intent) return null;
  const reply = (body: string, cacheable: boolean): FaqReply => ({
    text: body,
    suggestions: SUGGESTIONS.customer,
    cacheable,
    intent,
  });

  if (intent === 'appointments') {
    return reply(`Here are the appointments stored for your account: ${listAppointments(knowledge)}`, false);
  }
  if (intent === 'catalog') {
    return reply(`${knowledge.salonName} verified services and prices: ${listServices(knowledge)}.`, true);
  }
  if (intent === 'hours') {
    return reply(listHours(knowledge), true);
  }
  if (intent === 'stylists') {
    return reply(`Published stylists for ${knowledge.salonName}: ${listStylists(knowledge)}. Choose a stylist in Book to see current openings. I cannot invent availability.`, true);
  }
  if (intent === 'booking') {
    return reply('To book, open Book, choose a service, stylist, date, and an available time, then confirm. Availability is shown only for open slots in that flow. I cannot invent openings.', true);
  }
  return reply('Use Home for the salon overview, Book to schedule, My Appointments to review your visits, Gallery for looks, Loyalty for rewards, and Assistant for questions. Account details are in your profile menu.', true);
}

export function isPublicCacheableFaq(prompt: string) {
  const intent = classifyCustomerFaqIntent(prompt);
  return intent !== null && intent !== 'appointments';
}

export function isCacheableCustomerPrompt(prompt: string) {
  return isPublicCacheableFaq(prompt);
}
