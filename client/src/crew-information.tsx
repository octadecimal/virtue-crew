import {
  CalendarDays, CircleDollarSign, CircleHelp, CodeXml, Heart, HeartHandshake, Lock, MessageCircle, Phone, ScrollText, Shield, UsersRound, type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

export type StepCopy = {
  title: string; summary: string; connection?: string; invitation?: string; independence?: string;
  featuresTitle?: string; featuresTitleIcon?: LucideIcon; features?: { title: string; Icon: LucideIcon; description: string }[];
  rules?: [title: string, description: string | ReactNode[], link?: ReactNode, Icon?: LucideIcon][];
};

export const crewWelcome: StepCopy = {
  title: 'Welcome to Virtue Crew.',
  summary: 'We’re glad you’re here. Virtue Crew is a private, invite-only community for people in recovery who share a connection to Virtue.',
  connection: 'Whether you’re here to chat, meet up, or simply stay connected, this is a place to find encouragement and support one another along the way.',
  invitation: 'We encourage you to get involved, make new connections, and be part of the crew. There’s always room for you here.',
  independence: 'Virtue Crew is independent and is not affiliated with or endorsed by Virtue Recovery Center. No Virtue Recovery Center staff are members or have access to the site.',
  featuresTitle: 'What you can do with Virtue Crew',
  featuresTitleIcon: UsersRound,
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
    ['Keep it in the crew.', 'Respect each other’s privacy. Don’t share screenshots, conversations, or personal information outside the crew. While confidentiality is a shared expectation, it cannot be guaranteed. Be mindful of what you choose to share.', undefined, Lock],
    ['Speak from experience.', 'Share what’s worked for you. Listen without judgment, and avoid telling others how they should recover.', undefined, MessageCircle],
    ['Respect each other.', 'We’re all at different points in our recovery. There’s no competition, hierarchy, or single right way to recover.', undefined, HeartHandshake],
    ['Come as you are.', 'You don’t have to be having a good day to be here. It’s okay to struggle, ask for support, or simply listen.', undefined, Heart],
    ['Protect the space.', 'No harassment, discrimination, solicitation, or promotion of substance use.', undefined, Shield],
    ['Know our limits.', 'We’re peers, not professionals acting in a clinical capacity. The crew is not a substitute for treatment, medical advice, or emergency support.', undefined, CircleHelp],
  ],
};

export const crewOpenSource: StepCopy = {
  title: 'Our Commitment',
  summary: 'Virtue Crew is here to help us support one another in our recovery. It’s free, open-source software, built and maintained by volunteers who care about keeping our recovery community connected.',
  rules: [
    [
      'Free by principle',
      [
        'Everyone deserves connection and encouragement in recovery, regardless of what they can afford. Virtue Crew is free because its purpose is to serve our community and help us show up for one another.',
        'We don’t charge for access, display advertising, or seek to profit from anyone’s recovery. Our commitment is to the people who make up this community.',
        <>We also share a breakdown of <Link className="text-link" to="/expenses">Virtue Crew expenses</Link> so members can see what it costs to keep the service running.</>,
      ],
      undefined,
      CircleDollarSign,
    ],
    ['Built in a spirit of service', 'Volunteers give their time, skills, and care to keep this space going. Their work is an act of service to the crew, making it easier for us to reach out, stay connected, and be there for each other through the ups and downs of recovery.', undefined, HeartHandshake],
    [
      'A community built on trust',
      [
        'Virtue Crew is an invitation-only community. We believe that having a private space where we can connect with one another is an important part of fostering trust and meaningful relationships in recovery.',
        'Each of us has our own experiences, boundaries, and comfort levels. Participation is always a personal choice, and we respect each member’s right to engage in a way that feels right for them.',
      ],
      undefined,
      UsersRound,
    ],
    [
      'Open for everyone to improve',
      'We share our code under the MIT License so others can understand it, improve it, and use it to support their own communities. Bug reports, ideas, documentation, and code contributions all help us build something that serves people in recovery.',
      <a className="text-link" href="https://github.com/octadecimal/virtue-crew">View the project on GitHub</a>,
      CodeXml,
    ],
    [
      'Privacy is part of the commitment',
      [
        'Supporting one another in recovery takes trust. We believe that our personal information and recovery experiences belong to us, not to advertisers, businesses, or outside interests.',
        'We don’t sell members’ personal data, share it with outside parties for their own use, or use it for advertising. You have control over what you choose to share and with whom. You never need to share more than you’re comfortable with.',
        <>
          You also have the freedom to leave at any time. If you choose to permanently delete your account, your profile, messages, availability, and other account data are removed from the live database as described in our{' '}
          <Link className="text-link" to="/privacy">Privacy Policy</Link>. Recent activity log entries remain until their 90-day retention period ends, and earlier backups may still contain copies.
        </>,
        'We’re committed to respecting your boundaries, treating your information with care, and being transparent about how the app handles your data and the limits of its privacy protections.',
        'Open source means our software is public. Our community and members’ personal experiences are not.',
      ],
      <Link className="text-link" to="/privacy">Read our Privacy Policy</Link>,
      Lock,
    ],
    [
      'Shared expectations',
      'Our Terms of Service explain the responsibilities we share, how we protect the community, and the limits of a volunteer-run peer-support service.',
      <Link className="text-link" to="/terms">Read our Terms of Service</Link>,
      ScrollText,
    ],
  ],
};

export function StepContent({ data, nested = false, cards = false }: { data: StepCopy; nested?: boolean; cards?: boolean }) {
  const { summary, connection, invitation, independence, featuresTitle, featuresTitleIcon, features, rules } = data;
  const Heading = nested ? 'h3' : 'h2';
  const FeatureHeading = nested ? 'h4' : 'h3';
  const FeatureIcon = featuresTitleIcon;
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
          {rules.map(([title, description, link, Icon]) => (
            <section key={title} className={cards ? 'panel' : undefined}>
              <Heading className={cards ? 'flex items-center gap-2 text-base font-semibold [&>svg]:text-primary' : undefined}>
                {cards && Icon && <Icon aria-hidden="true" className="size-4 shrink-0" />}{title}
              </Heading>
              {(Array.isArray(description) ? description : [description]).map((paragraph, index) => (
                <p key={index} className={`${index === 0 ? 'mt-1' : 'mt-3'} text-muted`}>{paragraph}</p>
              ))}
              {link && <p className="mt-2">{link}</p>}
            </section>
          ))}
        </div>
      )}
      {features && (
        <section className="panel" aria-labelledby={featuresId}>
          <Heading id={featuresId} className={cards ? 'flex items-center gap-2 text-base font-semibold [&>svg]:text-primary' : undefined}>
            {cards && FeatureIcon && <FeatureIcon aria-hidden="true" className="size-4 shrink-0" />}{featuresTitle}
          </Heading>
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
