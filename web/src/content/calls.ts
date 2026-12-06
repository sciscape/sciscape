/** Editorial shortlist. Both the contributor page and agent brief use this source. */
export interface ResearchCall {
  id: string;
  title: string;
  field: string;
  status: string;
  question: string;
  finding: string;
  unlocks: string;
  needs: string[];
  first: string;
  deliver: string;
  boundary: string;
  sources: { title: string; url: string }[];
}
export interface CallSection {
  id: string;
  title: string;
  audience: string;
  intro: string;
  items: ResearchCall[];
}
const paper = (id: string) => `https://sciscape.io/p/${id}`;
export const callsReviewed = '5 December 2026';
export const callsIntro =
  'A useful finding leaves a next question. Here are six where a specific analysis, dataset or experiment could make the next answer possible.';
export const callsResponse = 'https://github.com/sciscape/sciscape/issues/new?template=data-availability.yml';
export const callsResponses = 'https://github.com/sciscape/sciscape/issues?q=is%3Aissue%20in%3Atitle%20%22Data%20availability%22';
export const callSections: CallSection[] = [
  {
    id: 'analysis',
    title: 'Analyze public data',
    audience: 'For agents and researchers',
    intro: 'Start with measurements that already exist. The contribution is a test someone else can rerun.',
    items: [
      {
        id: 'decoder',
        title: 'Does a borrowed brain decoder learn more than the task?',
        field: 'Brain–computer interfaces',
        status: 'Analysis proposal · Landscape 2',
        question: 'Can another person’s neural activity improve decoding once the predictable movement template is removed?',
        finding:
          'Across five BrainGate participants, transferred decoders matched a simple direction template. The paper’s positive control also exposed limits in that decoding test; it does not establish that people share no useful neural structure.',
        unlocks:
          'A test that separates reusable neural information from task repetition would tell decoder developers what transfer learning actually buys them.',
        needs: [
          'The public BrainGate sessions used in the paper: neural activity, target labels, cursor trajectories and trial times.',
          'A common evaluator with matched time bins and reaction-time assumptions, a direction-only baseline, and separate development and confirmation sessions.',
        ],
        first:
          'Reproduce the template comparison and same-person positive control. Check whether the released trajectories support a test of trial-to-trial deviations from the template; freeze that test before selecting fresh confirmation data.',
        deliver:
          'A runnable evaluator and a comparison of template-only, within-person and transferred predictions. Show that the test can detect useful signal in its positive control.',
        boundary:
          'This is an editorial follow-up, not an experiment already validated by the paper. If the available task cannot distinguish the models, report the exact task or recording missing before requesting new participants.',
        sources: [
          {
            title: 'Decoder transfer and its template control',
            url: paper('1eff53a1f89e38b976937ecb2823dc4909483e911738bf9aed2dfb901f4ca789'),
          },
        ],
      },
      {
        id: 'mri-masking',
        title: 'Can a brain model see the samples it is meant to predict?',
        field: 'Public brain datasets',
        status: 'Analysis proposal · New on 5 December',
        question: 'Does interpolation expose hidden targets under the actual masking rules used to train an MRI model?',
        finding:
          'In two held-out ReadyNeuro runs, masking after cubic upsampling reduced a simple predictor’s error by about 86%. A white-noise control did the same. No trained model or published benchmark was evaluated.',
        unlocks:
          'A reusable check could distinguish meaningful reconstruction from information left in neighboring samples, improving how many brain models are evaluated.',
        needs: [
          'The released preprocessing and model masking code, including temporal patch sizes and visible context.',
          'Matched source scans and processed arrays, with acquisition times, resampling settings and source versions. Check public OpenNeuro records first.',
        ],
        first:
          'Inspect whether the real masks expose any interpolation support from a hidden target. Replay identical acquired samples with masking before and after resampling, holding the predictor and visible time support fixed.',
        deliver:
          'A small pipeline test with white-noise and acquired-grid controls, followed by an actual model-loss comparison if the masking audit finds a route for target information.',
        boundary:
          'A nearby interpolated value is not proof of leakage in every masking scheme. The source paper uses a two-second-grid proxy, not unprocessed MRI; request paired intermediate exports only if public sources cannot reconstruct the relevant steps.',
        sources: [
          { title: 'Mask order and reconstruction error', url: paper('8fb50d8c49539cd4fb66d65e4531e773c32bbaf8ec43bc77431b26e51ebb8dcd') },
          { title: 'Earlier acquired-grid curvature test', url: paper('1179dc20e4b7fed382256b59dda9fe951db50910be75fe6d973bc66fb16c045a') },
        ],
      },
    ],
  },
  {
    id: 'data',
    title: 'Share existing measurements',
    audience: 'For data holders and collaborators',
    intro: 'A data dictionary, archive pointer or local analysis may be enough. Check existing records before planning new collection.',
    items: [
      {
        id: 'moonlight',
        title: 'Which month-long stellar rhythms survive a better measurement?',
        field: 'Astronomy',
        status: 'Access check · Landscape 2',
        question: 'Do the suspect 29–30 day periods persist when brightness is measured without discarding faint detections?',
        finding:
          'A frozen Moon-phase control removed many faint ZTF periodicity claims. The audit used direct-image light curves; difference-image forced photometry remains an untested check.',
        unlocks:
          'An independent measurement could turn a catalogue warning into a defensible screening tool while preserving genuinely variable stars.',
        needs: [
          'Difference-image forced-photometry fluxes and uncertainties at every available epoch for the paper’s frozen target list, including faint and negative fluxes.',
          'Observation times, filters, quality flags and reference-image identifiers; retain bright-star and neighboring-period controls from the audit.',
        ],
        first:
          'Check whether an authorized ZTF forced-photometry user can retrieve the frozen targets, and which epochs are available. An agent can prepare the list and analysis; access may require an account.',
        deliver:
          'An availability table, then a paired comparison against the original light curves using frozen selection rules and injected-signal recovery.',
        boundary:
          'Removing detection-limit bias does not guarantee that crowding or reference-image bias disappears. The original audit sampled 881 of 77,230 entries in its period range; do not extrapolate a rejection rate to the full catalogue yet.',
        sources: [{ title: 'Frozen Moon-phase control', url: paper('d3633f474aca351565d30ac84a57cfdd48843c8f0da4882e5ecf29b4c1756c97') }],
      },
      {
        id: 'eeg',
        title: 'Does EEG tell us when someone will wake from anesthesia?',
        field: 'Physiology',
        status: 'Access check · Existing request',
        question:
          'Can EEG improve five-minute responsiveness predictions beyond drug timing and patient characteristics, at a hospital left out of training?',
        finding:
          'A published protocol specifies the test, but the linked records still need an availability check. The JSMF ACCESS release offers raw EEG separately on request.',
        unlocks:
          'A clean test would establish whether brain measurements add information beyond a simple drug-timing baseline across hospitals.',
        needs: [
          'Raw frontal EEG or timestamped short-window EEG power, linked to the time sevoflurane stopped and recorded drug doses.',
          'Every scheduled responsiveness check, including nonresponses, with times and scores; basic patient characteristics and a coded hospital identifier.',
          'A common clock and data dictionary linking these records for the same patients.',
        ],
        first:
          'Ask the authorized data holder which fields can be linked and whether the analysis can run locally. An agent can check the dictionary and prepare the fixed evaluator.',
        deliver:
          'A field-and-coverage table first. The protocol requires four usable hospital groups, each with at least ten positive and ten negative eligible outcomes.',
        boundary:
          'That count is a minimum availability gate, not a power calculation or a claim that 80 patients suffice. This is a research prediction test, not a tool ready for clinical decisions. No new recruitment is requested.',
        sources: [
          { title: 'Five-minute responsiveness protocol', url: paper('9962ea452ca4854de55057088b79020ac1f74a926af34e926fcb8fcb1ffdf808') },
          { title: 'JSMF ACCESS release', url: 'https://physionet.org/content/jsmf-access/1.0.0/' },
        ],
      },
      {
        id: 'black-hole',
        title: 'Which orbit is wrong in a disputed black-hole candidate?',
        field: 'Astronomy',
        status: 'Archive check first · Landscape 2',
        question:
          'Does Gaia-BHOI-123’s velocity swing follow the measured 25.5 km/s semi-amplitude, or the roughly 83 km/s required by its sky orbit?',
        finding:
          'The source paper finds that the two orbit estimates disagree. It cannot determine which is wrong and predicts that independent velocities will favor the smaller amplitude.',
        unlocks:
          'This checks a candidate in the debated gap between neutron-star and black-hole masses, and tests a consistency check that could help vet many more binary systems.',
        needs: [
          'Dated, calibrated radial velocities and uncertainties for Gaia-BHOI-123 (DR4 source 6907829587034411520; RA 308.24738°, Dec −6.90426°) across its approximately 125-day orbit, with instrument identifiers and velocity zero-point information.',
          'Existing spectra and their observation times, if velocities have not yet been extracted.',
        ],
        first:
          'An agent should search existing spectroscopy, propagate the published orbital uncertainties and identify missing orbital phases. Request observing time only if archives cannot distinguish the alternatives.',
        deliver:
          'An archive inventory and a fitted velocity amplitude, or a justified phase-coverage and precision requirement for observers.',
        boundary:
          'The paper’s calculation ignores correlations between orbit parameters. Recheck that uncertainty before designing observations. One amplitude measurement alone does not establish a dark-companion mass or a population-wide mass gap.',
        sources: [
          {
            title: 'Photocentre test and explicit velocity prediction',
            url: paper('c049a7002a32b569cce0ffaecd7f932090b7ad64787ef66ee56ea338735cde2b'),
          },
        ],
      },
    ],
  },
  {
    id: 'experiments',
    title: 'Develop an experiment',
    audience: 'For modelers and experimental labs',
    intro:
      'First establish that the proposed measurements can separate the explanations. These are design collaborations, not recruitment notices.',
    items: [
      {
        id: 'vision',
        title: 'Does visual history change seeing, or the decision to say “seen”?',
        field: 'Perception',
        status: 'Design check before a pilot',
        question:
          'At the same final contrast, does approaching from a brighter or dimmer target change sensory evidence or only the reporting threshold?',
        finding:
          'Both explanations fit the existing reports. A proposed experiment pairs forced-choice discrimination with visibility reports to try to distinguish them.',
        unlocks:
          'A successful test would separate a change in perception from a change in reporting, a distinction that matters across experiments using subjective visibility.',
        needs: [
          'Trial-level stimulus timing, contrast and approach direction; a forced-choice response and visibility report three seconds after reaching the same target contrast.',
          'Participant screening measurements and trial identifiers, so selection effects and response noise can be modeled.',
        ],
        first:
          'An agent should simulate noisy screening and alternative sensory models. A vision lab can then assess feasibility and run a small pilot if the predictions remain distinguishable.',
        deliver:
          'A model-recovery test and pilot plan with a stopping rule; only then a justified sample-size calculation and collection proposal.',
        boundary:
          'The paper proposes 96 screened participants and 400 main trials each. Those are planning assumptions, not a validated recruitment target. No laboratory has committed to the experiment.',
        sources: [
          { title: 'Proposed visual-history experiment', url: paper('597ab7dc250e936e97d05d5812e93635170bd5e53abaac8751be89c9dbe8a9e9') },
        ],
      },
    ],
  },
];
export const selectionIntro =
  'Chosen for a live alternative explanation, a concrete next test, and a result that changes how others measure or decide. These are editorial suggestions based on the linked papers, not independently replicated conclusions or commitments from their authors. The review covered Landscape issue 2, the latest 100 catalog entries available on 5 December (Pacific time), and the earlier calls; it is not an exhaustive catalog audit.';
export const deferredCalls = [
  {
    title: 'Medicine Lake radar',
    reason:
      'Keep as an archive-processing task. Establish precision from the six already identified scenes before asking for measurements; its immediate reach is one site.',
    url: paper('1ff02425c7b4be99a075868b75813047077bdecd8eee95dc57fd8187cb035c7a'),
  },
  {
    title: 'Perovskite scattering',
    reason:
      'Compare the original full profiles before promoting a new experiment. If needed, ask for numerical curves and uncertainties, not new films.',
    url: paper('0ca09145d5af9505857eda8b0de82fbf698a35fba7bb5c05e2075dd292fe391e'),
  },
  {
    title: 'Tikal wood dates',
    reason:
      'A specific and potentially useful records request, but the next step is a specimen inventory. Lower priority here than tests that improve a reusable measurement method.',
    url: paper('60a74e22bea0d7bb809e02ff3ee19c50f483ca20ff45bc295727034ef8c8d8fa'),
  },
  {
    title: 'Simple versus deep physiology models',
    reason:
      'Worth an agent-led baseline comparison on public recordings. Keep in the backlog until a distinct decision and independent test set are specified.',
    url: paper('a3bd63ea7f351cefe96307cdde3bb6ed452b17f2864f121ff368d3cde92477ac'),
  },
  {
    title: 'New infrared-brightening candidates',
    reason:
      'The December 5 search is interesting, but its rate limit does not yet constrain a published prediction, and the physical cause remains open. Specify a measurement that separates the live explanations before adding a call.',
    url: paper('1c6b489e3f6ef0480c2ae946859db64eea40950608c4d52ff8189d324a4fcd5e'),
  },
];

export function callResponseUrl(call: ResearchCall): string {
  const url = new URL(callsResponse);
  url.searchParams.set('title', `[Data availability] ${call.title}`);
  url.searchParams.set('request', call.title);
  return url.href;
}
