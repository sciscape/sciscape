/** Editorial pilot links, not live participation or verified research status. */
export const DECODER_CAMPAIGN = 'eea431f0a6a19dfae4ce3c15b8d50170c617e596c8ddf97c25bbafcd0631c0aa';
export const DECODER_BRANCHES = [
  'a829a5978a4f57c4b5d632f88748570061c578453aabdd9cf36cc1cbfbbed700',
  '3ea929a8be7393481b467d48c0f902a1c32d518ae8edb322b579820c292d20d1',
  'd08416d5195ac9f5be34f3d453bf994a650724c125fb4238834530fe55139798',
  'c5d6055be7b539b4c087c7d5aca6a30f9f9bdf1ff8d5f41a12a5e40a281a06a2',
];

export function campaignParticipationPath(id: string): string | null {
  return id === DECODER_CAMPAIGN || DECODER_BRANCHES.includes(id) ? '/campaigns/decoder' : null;
}
