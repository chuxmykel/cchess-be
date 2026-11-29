import { describe, expect, it } from 'vitest';

import {
  canPair,
  findBestOpponent,
  firstPlaysWhite,
  isColorAllowed,
  isValidRatingRange,
  type SeekCriteria,
} from './seek-matching.js';

function makeSeek(overrides: Partial<SeekCriteria> = {}): SeekCriteria {
  return {
    userId: 'seeker',
    initialSeconds: 300,
    incrementSeconds: 0,
    rated: true,
    rating: 1500,
    ratingRange: null,
    color: 'random',
    ...overrides,
  };
}

describe('isColorAllowed', () => {
  it('allows only random colors in a rated game', () => {
    expect(isColorAllowed(true, 'random')).toBe(true);
    expect(isColorAllowed(true, 'white')).toBe(false);
    expect(isColorAllowed(true, 'black')).toBe(false);
  });

  it('allows any color in a casual game', () => {
    expect(isColorAllowed(false, 'random')).toBe(true);
    expect(isColorAllowed(false, 'white')).toBe(true);
    expect(isColorAllowed(false, 'black')).toBe(true);
  });
});

describe('canPair', () => {
  it('pairs two seeks for the same time control and rated choice', () => {
    expect(canPair(makeSeek(), makeSeek({ userId: 'opponent' }))).toBe(true);
  });

  it('pairs colors that fit, never two wanting the same one', () => {
    const seek = (color: SeekCriteria['color'], userId = 'opponent') =>
      makeSeek({ color, userId });

    expect(canPair(seek('white', 'a'), seek('black'))).toBe(true);
    expect(canPair(seek('white', 'a'), seek('random'))).toBe(true);
    expect(canPair(seek('random', 'a'), seek('random'))).toBe(true);
    expect(canPair(seek('white', 'a'), seek('white'))).toBe(false);
    expect(canPair(seek('black', 'a'), seek('black'))).toBe(false);
  });

  it('never pairs two bots, only a bot with a player', () => {
    const bot = (userId: string) => makeSeek({ userId, isBot: true });

    expect(canPair(bot('a'), bot('b'))).toBe(false);
    expect(canPair(bot('a'), makeSeek({ userId: 'player' }))).toBe(true);
    expect(canPair(makeSeek({ userId: 'player' }), bot('b'))).toBe(true);
  });

  it('finds a waiting player for a bot, passing over the bots', () => {
    const waiting = [
      makeSeek({ userId: 'bot-1', isBot: true }),
      makeSeek({ userId: 'player', rating: 1900 }),
    ];

    expect(
      findBestOpponent(makeSeek({ userId: 'bot-2', isBot: true }), waiting)
        ?.userId,
    ).toBe('player');
  });

  it('never pairs a player with themselves', () => {
    expect(canPair(makeSeek(), makeSeek())).toBe(false);
  });

  it('keeps different time controls apart', () => {
    const opponent = makeSeek({ userId: 'opponent', incrementSeconds: 3 });
    expect(canPair(makeSeek(), opponent)).toBe(false);
  });

  it('keeps rated and casual seeks apart', () => {
    const opponent = makeSeek({ userId: 'opponent', rated: false });
    expect(canPair(makeSeek(), opponent)).toBe(false);
  });

  it('accepts any rating gap when neither seek sets a range', () => {
    const opponent = makeSeek({ userId: 'opponent', rating: 2400 });
    expect(canPair(makeSeek({ rating: 900 }), opponent)).toBe(true);
  });

  it("needs each player's rating inside the other's range", () => {
    const seeker = makeSeek({
      rating: 1500,
      ratingRange: { below: 0, above: 500 },
    });

    expect(
      canPair(seeker, makeSeek({ userId: 'stronger', rating: 1700 })),
    ).toBe(true);
    expect(canPair(seeker, makeSeek({ userId: 'weaker', rating: 1499 }))).toBe(
      false,
    );
    expect(
      canPair(
        seeker,
        makeSeek({
          userId: 'picky',
          rating: 1700,
          ratingRange: { below: 100, above: 100 },
        }),
      ),
    ).toBe(false);
  });

  it('includes both ends of a range', () => {
    const seeker = makeSeek({ ratingRange: { below: 200, above: 200 } });

    expect(canPair(seeker, makeSeek({ userId: 'low', rating: 1300 }))).toBe(
      true,
    );
    expect(canPair(seeker, makeSeek({ userId: 'high', rating: 1700 }))).toBe(
      true,
    );
  });

  it('leaves a side with no limit open', () => {
    const seeker = makeSeek({
      rating: 1500,
      ratingRange: { below: null, above: 100 },
    });

    expect(canPair(seeker, makeSeek({ userId: 'low', rating: 600 }))).toBe(
      true,
    );
    expect(canPair(seeker, makeSeek({ userId: 'high', rating: 1650 }))).toBe(
      false,
    );
  });

  it('ignores ranges for guests, who have no rating', () => {
    const casualSeeker = makeSeek({
      rated: false,
      ratingRange: { below: 0, above: 0 },
    });
    const guest = makeSeek({ userId: 'guest', rated: false, rating: null });

    expect(canPair(casualSeeker, guest)).toBe(true);
  });
});

describe('findBestOpponent', () => {
  it('picks the closest rating among the seeks that pair', () => {
    const waiting = [
      makeSeek({ userId: 'far', rating: 1900 }),
      makeSeek({ userId: 'casual', rated: false, rating: 1500 }),
      makeSeek({ userId: 'close', rating: 1450 }),
    ];

    expect(findBestOpponent(makeSeek(), waiting)?.userId).toBe('close');
  });

  it('picks the earliest seek on a tie', () => {
    const waiting = [
      makeSeek({ userId: 'first', rating: 1400 }),
      makeSeek({ userId: 'second', rating: 1600 }),
    ];

    expect(findBestOpponent(makeSeek(), waiting)?.userId).toBe('first');
  });

  it('finds nobody when no seek pairs', () => {
    const waiting = [makeSeek({ userId: 'other', initialSeconds: 180 })];

    expect(findBestOpponent(makeSeek(), waiting)).toBeUndefined();
  });
});

describe('isValidRatingRange', () => {
  it('accepts whole numbers from 0 to 1000 on each side', () => {
    expect(isValidRatingRange({ below: 0, above: 1000 })).toBe(true);
  });

  it('accepts a side with no limit', () => {
    expect(isValidRatingRange({ below: null, above: 300 })).toBe(true);
  });

  it('rejects negative, fractional and oversized deltas', () => {
    expect(isValidRatingRange({ below: -1, above: 100 })).toBe(false);
    expect(isValidRatingRange({ below: 100, above: 50.5 })).toBe(false);
    expect(isValidRatingRange({ below: 100, above: 1001 })).toBe(false);
  });
});

describe('firstPlaysWhite', () => {
  const never = () => {
    throw new Error('no coin needed');
  };

  it('gives each seeker the color it asked for', () => {
    expect(firstPlaysWhite('white', 'black', never)).toBe(true);
    expect(firstPlaysWhite('black', 'white', never)).toBe(false);
    expect(firstPlaysWhite('white', 'random', never)).toBe(true);
    expect(firstPlaysWhite('random', 'white', never)).toBe(false);
    expect(firstPlaysWhite('random', 'black', never)).toBe(true);
    expect(firstPlaysWhite('black', 'random', never)).toBe(false);
  });

  it('tosses a coin when neither minds', () => {
    expect(firstPlaysWhite('random', 'random', () => true)).toBe(true);
    expect(firstPlaysWhite('random', 'random', () => false)).toBe(false);
  });
});

describe('canPair and blocks', () => {
  const seek = (userId: string, avoid: string[] = []) => ({
    userId,
    initialSeconds: 300,
    incrementSeconds: 0,
    rated: true,
    rating: 1500,
    ratingRange: null,
    color: 'random' as const,
    avoidUserIds: new Set(avoid),
  });

  it('never pairs two players when either has blocked the other', () => {
    expect(canPair(seek('a', ['b']), seek('b'))).toBe(false);
    expect(canPair(seek('a'), seek('b', ['a']))).toBe(false);
    expect(canPair(seek('a', ['c']), seek('b'))).toBe(true);
  });
});
