/**
 * Newsletters (owner 2026-12-10): what a new newsletter starts from.
 *
 * "year-2026" is the owner's year-end letter as designed with them. Its figures came from production on 2026-12-10
 * (2027 registrations, selection tests, platform accounts) or from the owner (27 countries at the Pan-African
 * Informatics Olympiad, Edmond joining MIT, the Mathematics teachers of four schools, the team leaders, the head coaches who completed
 * their work, the six new coaches, Queen
 * Nkundabagenzi joining as Finance Manager, the
 * students who built the LMS); everything else is in
 * [square brackets] for the owner to fill in.
 */
import type { NewsletterContent } from './newsletter-content.js';

export const TEMPLATES = ['year-2026', 'blank'] as const;
export type TemplateKey = (typeof TEMPLATES)[number];

const REGISTER = 'https://lms.rwandaolympiadfoundation.org/competitions/register';

export function template(key: TemplateKey): NewsletterContent {
  return key === 'year-2026' ? year2026() : blank();
}

function blank(): NewsletterContent {
  return {
    subject: '', preheader: '', issueLabel: 'Newsletter',
    sections: [
      { id: 'hero', type: 'hero', kicker: '', title: '[Title]', text: '[One or two sentences introducing this issue.]', image: { kind: 'builtin', key: 'pamo-stage' } },
      { id: 'letter', type: 'text', heading: '', body: 'Dear friends of ROF,\n\n[Your message.]', align: 'left' },
    ],
  };
}

function year2026(): NewsletterContent {
  return {
    subject:    'ROF 2026: Year in Review',
    preheader:  'We organised the Pan-African Informatics Olympiad with 27 countries. PAMO, EAMO, EGMO, IMO, four camps, the selection tests, and registration for 2027 is now open.',
    issueLabel: 'Newsletter · December 2026',
    sections: [
      {
        id: 'hero', type: 'hero', kicker: 'Year in Review', title: '2026: a year of Olympiads, camps and young talent',
        text: "From the national competitions to the world stage at the IMO, here is what Rwanda's young problem solvers achieved this year, and what comes next.",
        image: { kind: 'builtin', key: 'pamo-stage' },
      },
      {
        id: 'letter', type: 'text', heading: '', align: 'left',
        body: 'Dear friends of ROF,\n\n'
          + 'As 2026 comes to an end, we want to thank every student, teacher, coach, school and parent who made this year possible. '
          + 'Together we ran national competitions, organised the Pan-African Informatics Olympiad for 27 countries and, with UR-CST, the East African Mathematical Olympiad, '
          + 'sent Rwandan teams to four '
          + 'international Olympiads, held four training camps, selected the next group of students in Physics, Computing and Mathematics, '
          + 'and voted new coaches in all three Olympiad pathways.\n\n'
          + 'And the next chapter has already begun: **registration for the 2027 competitions is open.**',
      },
      {
        id: 'open', type: 'callout', badge: 'Now open', title: 'ROF Olympiad Competitions 2027',
        text: 'Schools can register until **7 January 2027**. The competition takes place on **15 January 2027**. Schools from 29 districts in all 5 provinces have already registered.',
        buttonLabel: 'Register your school →', buttonUrl: REGISTER,
      },
      {
        id: 'numbers', type: 'stats', tone: 'blue', kicker: '2026 in numbers', title: 'A year to be proud of', intro: '', note: '',
        items: [
          { value: '4', label: 'international Olympiads' },
          { value: '4', label: 'national training camps' },
          { value: '330', label: 'selection test papers written' },
          { value: '247', label: 'schools already registered for 2027' },
          { value: '52,348', label: 'students expected in 2027' },
          { value: '27', label: 'countries at the Olympiad we organised' },
        ],
      },
      {
        id: 'paio', type: 'feature', badge: 'Organised by ROF', title: 'Pan-African Informatics Olympiad [2026]',
        text: 'This year ROF organised the Pan-African Informatics Olympiad, bringing together young programmers from across the continent in [city, dates].',
        image: { kind: 'builtin', key: 'pamo-stage' },
        items: [{ value: '27', label: 'countries' }, { value: '[x]', label: 'students' }],
        note: '[Optional: how Team Rwanda did, e.g. medals]', buttonLabel: '', buttonUrl: '',
      },
      {
        id: 'competitions', type: 'article', kicker: 'At home', title: 'ROF Competitions 2026', image: { kind: 'builtin', key: 'exam-hall' },
        body: 'Students from primary and secondary schools across Rwanda sat the national competitions. [number] schools and [number] students took part, and the best performers went on to our training camps and selection tests.',
      },
      {
        id: 'teachers', type: 'gallery', kicker: 'Thank you', title: 'Thank you to our Mathematics teachers',
        intro: 'Thanks to the Mathematics teachers of these schools, who gave many young people the opportunity to take part in our Olympiad competitions.',
        items: [
          { image: null, label: 'Mathematics teachers', title: 'Groupe Scolaire Officiel de Butare', text: '[Teacher names] · Huye' },
          { image: null, label: 'Mathematics teachers', title: 'Hope Haven Christian School', text: '[Teacher names] · Gasabo' },
          { image: null, label: 'Mathematics teachers', title: 'G.S Paysannat L B', text: '[Teacher names] · Kirehe' },
          { image: null, label: 'Mathematics teachers', title: 'Kagarama Secondary School', text: '[Teacher names] · Kicukiro' },
        ],
      },
      {
        id: 'olympiads', type: 'cards', kicker: 'On the world stage', title: 'Team Rwanda at four international Olympiads',
        intro: 'Our students represented Rwanda across Africa and the world, learning from the best young mathematicians of their age.',
        image: { kind: 'builtin', key: 'pamo-flags' },
        items: [
          { title: 'PAMO', subtitle: 'Pan-African Mathematics Olympiad', text: '[city, country]\n[n] students · [medals / honourable mentions]' },
          { title: 'EAMO', subtitle: 'East African Mathematical Olympiad', text: 'Organised by ROF with **UR-CST** · [city]\n[n] students · [medals / honourable mentions]' },
          { title: 'EGMO', subtitle: "European Girls' Mathematical Olympiad", text: '[city, country]\n[n] girls · [medals / honourable mentions]' },
          { title: 'IMO', subtitle: 'International Mathematical Olympiad', text: '[city, country]\n[n] students · [medals / honourable mentions]' },
        ],
        quote: '[A short quote from one of our team members about representing Rwanda.]', quoteBy: '**[Name]** · [Olympiad, year]',
      },
      {
        id: 'team-leaders', type: 'cards', kicker: 'Thank you', title: 'Thank you to our team leaders',
        intro: 'Thanks to all the team leaders who escorted Team Rwanda to the Olympiad competitions this year, and looked after our students far from home.',
        image: null,
        items: [
          { title: 'PAMO', subtitle: 'Team leaders', text: '[Names]' },
          { title: 'EAMO', subtitle: 'Team leaders', text: '[Names]' },
          { title: 'EGMO', subtitle: 'Team leaders', text: '[Names]' },
          { title: 'IMO', subtitle: 'Team leaders', text: '[Names]' },
        ],
        quote: '', quoteBy: '',
      },
      {
        id: 'camps', type: 'gallery', kicker: 'Training', title: 'Our camps, all year round',
        intro: 'Our camps bring together the most promising students with experienced coaches for days of problem solving, lectures and practice tests.',
        items: [
          { image: { kind: 'builtin', key: 'students-solving' }, label: 'April', title: 'April Camp', text: '[n] students prepared for the international Olympiads.' },
          { image: { kind: 'builtin', key: 'teacher-explaining' }, label: 'Summer', title: 'Summer Camp', text: '[n] students, [n] days of training with our coaches.' },
          { image: { kind: 'builtin', key: 'teachers-workshop' }, label: '[month]', title: 'Kangaroo Camp', text: '[n] younger students discovered olympiad mathematics.' },
          { image: { kind: 'builtin', key: 'pamo-team' }, label: 'December', title: 'December Camp', text: 'The students selected in November are training now, closing the year with [n] days of camp.' },
          { image: null, label: '[month]', title: 'MIT Camp', text: 'Hosted by the **African Olympiad Academy (AOA)**. [n] students, [n] days.' },
        ],
      },
      {
        id: 'head-coaches', type: 'cards', kicker: 'Thank you', title: 'Thank you, Head Coaches',
        intro: 'Our thanks go to the head coaches who completed their work with ROF. They did really amazing work for the ROF family.',
        image: null,
        items: [
          { title: 'Claudine', subtitle: 'Head Coach · Mathematics', text: '' },
          { title: 'Innocent', subtitle: 'Head Coach · Mathematics', text: '' },
          { title: 'Rodrigue', subtitle: 'Head Coach · Physics', text: '' },
          { title: 'Norbert', subtitle: 'Head Coach · Computing', text: '' },
        ],
        quote: '', quoteBy: '',
      },
      {
        id: 'coaches', type: 'people', kicker: 'Welcome', title: 'Our new coaches',
        intro: 'This year we voted new coaches in all three Olympiad pathways. Welcome to the team!',
        items: [
          { image: null, name: 'Kagaba', detail: '', label: 'Coach', highlight: 'Computing', sub: '' },
          { image: null, name: 'Esther', detail: '', label: 'Coach', highlight: 'Computing', sub: '' },
          { image: null, name: 'Emmanuel', detail: '', label: 'Coach', highlight: 'Mathematics', sub: '' },
          { image: null, name: 'Ange', detail: '', label: 'Coach', highlight: 'Mathematics', sub: '' },
          { image: null, name: 'Savio', detail: '', label: 'Coach', highlight: 'Physics', sub: '' },
          { image: null, name: 'Marie Claire', detail: '', label: 'Coach', highlight: 'Physics', sub: '' },
        ],
      },
      {
        id: 'finance', type: 'callout', badge: 'Welcome', title: 'Queen Nkundabagenzi joins ROF as Finance Manager',
        text: 'We are happy to welcome **Queen Nkundabagenzi**, who joined the Rwanda Olympiad Foundation as our Finance Manager. Welcome to the team, Queen!',
        buttonLabel: '', buttonUrl: '',
      },
      {
        id: 'selection', type: 'bars', kicker: '20 – 21 November 2026', title: 'Invitation Selection Tests',
        intro: 'Students wrote six selection tests in three subjects, submitted and marked on the ROF learning platform. The best were invited to the December Camp.',
        items: [
          { label: 'Mathematics', value: 121, detail: 'students · Junior, Middle, Senior' },
          { label: 'Physics', value: 95, detail: 'students · Junior, Senior' },
          { label: 'Computing', value: 81, detail: 'students · All classes' },
        ],
        note: '330 papers in total.',
      },
      {
        id: 'alumni', type: 'people', kicker: 'Our alumni', title: 'From Olympiad camps to world-class universities',
        intro: 'This year, ROF alumni are joining some of the best universities in the world. We are proud of them.',
        items: [
          { image: null, name: 'Edmond [surname]', detail: '[Olympiads, e.g. PAMO, IMO]', label: 'Joining', highlight: 'MIT', sub: 'Massachusetts Institute of Technology, USA' },
          { image: null, name: '[Name]', detail: '[Olympiads]', label: 'Joining', highlight: '[University]', sub: '[Full name, country]' },
          { image: null, name: '[Name]', detail: '[Olympiads]', label: 'Joining', highlight: '[University]', sub: '[Full name, country]' },
        ],
      },
      {
        id: 'lms', type: 'cards', kicker: 'A life-changing game', title: 'Our own Learning Management System, built by ROF students',
        intro: 'Thanks to the ROF students who worked with Theoneste to build the Rwanda Olympiad Foundation Learning Management System. '
          + 'Registrations, tests, marking, results and camp invitations now happen in one place.',
        image: null,
        items: [
          { title: 'Dorcas', subtitle: 'ROF student · LMS team', text: '' },
          { title: 'Bonte', subtitle: 'ROF student · LMS team', text: '' },
          { title: 'Zawadi', subtitle: 'ROF student · LMS team', text: '' },
          { title: 'Belinda', subtitle: 'ROF student · LMS team', text: '' },
        ],
        quote: '', quoteBy: '',
      },
      {
        id: 'community', type: 'stats', tone: 'light', kicker: '', title: 'Thank you to our community',
        intro: 'Thank you to the **thousands of teachers and schools** who believed in our vision and joined us to transform the lives of young people. '
          + 'None of this happens without the people behind the students. Our learning platform now brings together:',
        items: [
          { value: '424', label: 'teachers' },
          { value: '76', label: 'coaches and head coaches' },
          { value: '217', label: 'students learning online' },
        ],
        note: 'Special thanks to the **University of Rwanda, College of Science and Technology (UR-CST)** for working with us to organise EAMO, '
          + 'and to the **African Olympiad Academy (AOA)** for hosting our MIT Camp. '
          + "We are also grateful to our partners, to the schools that host us, and to the parents who support their children's passion every day. [Optional: name other partners or sponsors here]",
      },
      {
        id: 'funders', type: 'logos', kicker: 'With gratitude', title: 'Thank you to our funders',
        intro: 'Everything in this newsletter was made possible by the organisations that fund our work.',
        items: [
          { image: null, name: '[Funder name]', text: '[What they supported]' },
          { image: null, name: '[Funder name]', text: '[What they supported]' },
          { image: null, name: '[Funder name]', text: '[What they supported]' },
        ],
        note: '**We could not have done this without your support.**',
      },
      {
        id: 'cta', type: 'feature', badge: 'Looking ahead', title: 'Registration for 2027 is open!',
        text: '247 schools have already registered. Make sure yours is one of them.',
        image: { kind: 'builtin', key: 'students-solving' },
        items: [{ value: '7 Jan', label: 'registration closes' }, { value: '15 Jan', label: 'competition day' }],
        note: '', buttonLabel: 'Register your school', buttonUrl: REGISTER,
      },
      {
        id: 'closing', type: 'text', heading: '', align: 'center',
        body: 'Merry Christmas and a happy New Year 2027 from all of us at ROF.\n\n**The Rwanda Olympiad Foundation team**',
      },
    ],
  };
}
