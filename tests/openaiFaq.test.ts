import assert from 'node:assert/strict';
import test from 'node:test';
import { answerCustomerFaq, classifyCustomerFaqIntent } from '../src/server/ai/faq';
import type { CustomerKnowledge } from '../src/server/ai/knowledge';

const knowledge: CustomerKnowledge = {
  salonName: 'Fixture Salon',
  hoursNote: 'Published hours come from each active stylist’s stored weekly availability. Open times still have to be confirmed in Book.',
  services: [{ name: 'Silk Press', category: 'Silk Press', price: 75, durationMinutes: 90, description: 'Smooth finish' }],
  stylists: [{ name: 'Amina', roleTitle: 'Master Stylist', specialties: ['Silk Press'], hours: ['Monday: 9:00 AM–5:00 PM'] }],
  appointments: [{ date: '2026-12-22', time: '10:00 AM', serviceName: 'Silk Press', stylistName: 'Amina', status: 'upcoming' }],
};

test('straightforward salon questions keep deterministic FAQ answers', () => {
  assert.equal(classifyCustomerFaqIntent('What services and prices do you offer?'), 'catalog');
  assert.equal(classifyCustomerFaqIntent('How much are starter locs & retwists?'), 'catalog');
  assert.equal(classifyCustomerFaqIntent('What are your hours?'), 'hours');
  assert.equal(classifyCustomerFaqIntent('How do I book an appointment?'), 'booking');
  assert.equal(classifyCustomerFaqIntent('Which stylist should I book?'), 'stylists');
  assert.equal(classifyCustomerFaqIntent('Where is loyalty?'), 'navigation');
  assert.equal(classifyCustomerFaqIntent('Where can I see my appointments?'), 'navigation');
  assert.equal(classifyCustomerFaqIntent('When is my appointment?'), 'appointments');
  assert.match(answerCustomerFaq('Where is loyalty?', knowledge)!.text, /Loyalty/);
});

test('ambiguous hair-care, prep, navigation-like product, and service-fit questions go to the provider', () => {
  for (const prompt of [
    'How can I protect my hair between appointments?',
    'Which salon service fits my needs?',
    'How can I prepare for my appointment?',
    'How should I care for my hair after a service?',
    'Recommend a silk press routine for humidity',
    'Where can I find a heat protectant?',
    'What heat protectant should I use at home?',
    'What heat protectant prevents heat damage?',
    'Give me a custom silk press routine for humidity',
  ]) {
    assert.equal(classifyCustomerFaqIntent(prompt), null, prompt);
    assert.equal(answerCustomerFaq(prompt, knowledge), null, prompt);
  }
});

test('mixed-intent questions, including pricing combined with hair-care advice, go to the provider', () => {
  for (const prompt of [
    'How much does it cost to care for 4C hair after a silk press?',
    'How much does it cost to prepare for my appointment?',
    'How much is a silk press and how should I care for it afterward?',
    'What are your prices and how do I book an appointment?',
    'How much is a silk press and what are your hours?',
    'What are your prices and hours?',
    'Which stylist should I book and how much is a silk press?',
  ]) {
    assert.equal(classifyCustomerFaqIntent(prompt), null, prompt);
    assert.equal(answerCustomerFaq(prompt, knowledge), null, prompt);
  }
});
