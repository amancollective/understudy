// A made-up client for the demo: Kemp Plumbing. Nothing here is a real business.
export const WIDGET = {
  name: 'Kemp Assistant',
  business: 'Kemp Plumbing',
  greeting: "Hi! I'm the Kemp Plumbing assistant. Ask me about callouts, prices or booking a visit.",
  colour: '#1F6FEB',
};

const page = (title, url, text) => ({ title, url: `https://kempplumbing.example${url}`, text });

export const PASSAGES = [
  page('Emergency callouts', '/emergency', 'We take emergency callouts every day of the year, including Sundays and bank holidays. For burst pipes, leaks and no hot water, a plumber can usually reach homes in Northfield within two hours. Emergency callouts cost £95 for the first hour, then £25 for each extra half hour.'),
  page('Prices', '/pricing', 'Standard visits are £65 for the first hour on weekdays between 8am and 6pm, then £20 for each extra half hour. Boiler servicing is £80. Parts are charged at cost. We give a written quote before any job over £300.'),
  page('Boilers', '/boilers', 'We service and repair Worcester Bosch, Vaillant, Baxi and Ideal boilers. All our heating engineers are Gas Safe registered. A yearly boiler service costs £80 and takes about an hour.'),
  page('Areas we cover', '/areas', 'We cover Northfield, Eastgate, Millbrook and the villages within 15 miles of Northfield.'),
  page('About us', '/about', 'Kemp Plumbing is a family business started in 1998. We have eight plumbers and two heating engineers. Every job comes with a 12 month guarantee on our work.'),
  page('Booking', '/contact', 'To book a visit, call 01632 960 123 or leave your details and we will call you back. The office is open Monday to Friday, 8am to 6pm, and Saturday 9am to 1pm.'),
];

const LEAD = /\b(quote|book|booking|appointment|call me|call back|callback|send someone|someone to come)\b/i;
const CONTACT = /(\+?\d[\d\s-]{8,}\d|[^\s@]+@[^\s@]+\.[a-z]{2,})/i;

/** The demo's stand-in for Claude: the best passage, or a request for details. */
export function demoReply(index, message, state, words = (t) => t.toLowerCase().split(/[^a-z0-9£]+/).filter((w) => w.length > 2)) {
  const contact = CONTACT.exec(message);
  if (state.askedForDetails && contact) {
    state.askedForDetails = false;
    return `Thanks! I've passed ${contact[1].trim()} to the Kemp Plumbing team, and someone will call you back. (In the demo nothing is sent. In Understudy, the client gets an email and the lead shows in their dashboard.)`;
  }
  if (LEAD.test(message)) {
    state.askedForDetails = true;
    return "I can pass your details to the team so they can call you back. What's your name, the best phone number or email, and what do you need help with?";
  }
  const best = index.search(message, 1)[0];
  if (!best || best.score < 1) return "I'm not sure about that, and I don't want to guess. I can pass your details to the team so someone can get back to you. Would that help?";
  const sentences = (best.text.match(/[^.!?]+[.!?]/g) ?? [best.text]).map((x) => x.trim());
  const asked = new Set(words(message).map((w) => w.slice(0, 5)));
  const scored = sentences.map((x, i) => ({ x, i, n: words(x).filter((w) => asked.has(w.slice(0, 5))).length }));
  const pick = scored.filter((s) => s.n > 0).sort((a, b) => b.n - a.n).slice(0, 2).sort((a, b) => a.i - b.i);
  return (pick.length ? pick : scored.slice(0, 2)).map((s) => s.x).join(' ');
}
