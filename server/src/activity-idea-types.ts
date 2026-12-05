export interface ActivityIdea {
  id: number;
  title: string;
  description: string | null;
  authorName: string | null;
  volunteerName: string | null;
  expiresAt: number;
  state: 'open' | 'closed' | 'expired' | 'converted';
  meetupId: number | null;
  interestCount: number;
  interested: boolean;
  canConvert: boolean;
  canClose: boolean;
}
