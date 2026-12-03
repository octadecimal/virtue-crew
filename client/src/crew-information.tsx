import { CalendarDays, Lock, MessageCircle, Phone, UsersRound, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

export type StepCopy = {
  title: string; summary: string; connection?: string; invitation?: string; independence?: string;
  featuresTitle?: string; features?: { title: string; Icon: LucideIcon; description: string }[];
  rules?: [title: string, description: string, link?: ReactNode][];
};

export const crewWelcome: StepCopy = {
  title: 'Welcome to Virtue Crew.',
  summary: 'We’re glad you’re here. Virtue Crew is a private, invite-only community for people in recovery who share a connection to Virtue.',
  connection: 'Whether you’re here to chat, meet up, or simply stay connected, this is a place to find encouragement and support one another along the way.',
  invitation: 'We encourage you to get involved, make new connections, and be part of the crew. There’s always room for you here.',
  independence: 'Virtue Crew is independent and is not affiliated with or endorsed by Virtue Recovery Center. No Virtue Recovery Center staff are members or have access to the site.',
  featuresTitle: 'What you can do with Virtue Crew',
  features: [
    {
      title: 'Stay Connected',
      Icon: UsersRound,
      description: 'Staying connected is one of the most important parts of recovery. Virtue Crew helps us keep in touch and support each other in staying sober.',
    },
    {
      title: 'Meetups',
      Icon: CalendarDays,
      description: 'Plan or join an in-person or virtual meetup. Virtue Crew finds where members’ schedules overlap and suggests days and times when the most people can meet.',
    },
    {
      title: 'Chat',
      Icon: MessageCircle,
      description: 'Send a message to the whole crew or talk privately with one person.',
    },
    {
      title: 'Reach Out',
      Icon: Phone,
      description: 'Need someone to talk to? Open Crew and look for members with the ‘Available to call’ badge.',
    },
    {
      title: 'Privacy',
      Icon: Lock,
      description: 'You choose how much to share. Keep your phone number and email private, or share them with selected members or the whole crew.',
    },
  ],
};

export const crewCode: StepCopy = {
  title: 'The Crew Code',
  summary: 'This is our space. Let’s keep it a place where everyone feels comfortable, respected, and supported.',
  rules: [
    ['Keep it in the crew.', 'Respect each other’s privacy. Don’t share screenshots, conversations, or personal information outside the crew. While confidentiality is a shared expectation, it cannot be guaranteed. Be mindful of what you choose to share.'],
    ['Speak from experience.', 'Share what’s worked for you. Listen without judgment, and avoid telling others how they should recover.'],
    ['Respect each other.', 'We’re all at different points in our recovery. There’s no competition, hierarchy, or single right way to recover.'],
    ['Come as you are.', 'You don’t have to be having a good day to be here. It’s okay to struggle, ask for support, or simply listen.'],
    ['Protect the space.', 'No harassment, discrimination, solicitation, or promotion of substance use.'],
    ['Know our limits.', 'We’re peers, not professionals acting in a clinical capacity. The crew is not a substitute for treatment, medical advice, or emergency support.'],
  ],
};

export const crewOpenSource: StepCopy = {
  title: 'Our Commitment',
  summary: 'Virtue Crew is free, open-source software, built and maintained by volunteers to help us stay connected and support one another.',
  rules: [
    ['Free, because connection matters', 'Being part of the crew shouldn’t depend on what you can afford. This project is here to serve the community, not to make a profit.'],
    ['Built by volunteers', 'People give their time and care to keep Virtue Crew going. It’s a shared effort, guided by what helps the crew.'],
    [
      'Open for everyone to improve',
      'The code is shared under the MIT License so anyone can see how it works, learn from it, and help make it better. Bug reports, ideas, documentation, and code contributions are welcome.',
      <a className="text-link" href="https://github.com/octadecimal/virtue-crew">View the project on GitHub</a>,
    ],
    [
      'Privacy is part of the commitment',
      'We’re committed to treating members’ information with care, giving you control over what you share, and being clear about how the app uses your data and where its limits are. Open source means the software is public; it doesn’t make members’ profiles or conversations public.',
      <Link className="text-link" to="/privacy">Read our Privacy Policy</Link>,
    ],
  ],
};

export function StepContent({ data, nested = false }: { data: StepCopy; nested?: boolean }) {
  const { summary, connection, invitation, independence, featuresTitle, features, rules } = data;
  const Heading = nested ? 'h3' : 'h2';
  const FeatureHeading = nested ? 'h4' : 'h3';
  const featuresId = nested ? 'crew-features' : 'setup-features';
  return (
    <>
      <div className="mb-5">
        <p className="subtitle">{summary}</p>
        {connection && <p className="subtitle mt-3">{connection}</p>}
        {invitation && <p className="subtitle mt-3">{invitation}</p>}
        {independence && (
          <>
            <hr className="my-4 border-border" />
            <p className="subtitle mt-3 text-[0.8125rem] font-bold leading-5">{independence}</p>
          </>
        )}
      </div>
      {rules && (
        <div className="grid gap-4">
          {rules.map(([title, description, link]) => (
            <div key={title}>
              <Heading>{title}</Heading>
              <p className="mt-1 text-muted">{description}</p>
              {link && <p className="mt-2">{link}</p>}
            </div>
          ))}
        </div>
      )}
      {features && (
        <section className="panel" aria-labelledby={featuresId}>
          <Heading id={featuresId}>{featuresTitle}</Heading>
          <div className="mt-3 divide-y divide-border">
            {features.map(({ title, Icon, description }) => (
              <div key={title} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                <Icon size={18} className="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
                <div>
                  <FeatureHeading>{title}</FeatureHeading>
                  <p className="mt-1 text-sm text-muted">{description}</p>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
