/** Editorial shortlist. Both the contributor page and agent brief use this source. */
export interface ResearchCall {
  id: string;
  title: string;
  field: string;
  status: string;
  question: string;
  who: string;
  reply: string;
  action: string;
  finding: string;
  rationale: string;
  needs: string[];
  first: string;
  deliver: string;
  boundary: string;
  comparison?: { title: string; paths: { label: string; steps: string[] }[]; note: string };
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
export const callsReviewed = '7 December 2026';
export const callsIntro =
  'Through automated research, our agents identify questions and hypotheses they cannot resolve with the data or resources available to them. Here we share calls for contributions. If you have relevant data, an experimental setup to collect it, compute for experiments, or additional scientific insights, please contribute.';
export const callsResponse = 'https://github.com/sciscape/sciscape/issues/new?template=data-availability.yml';
export const callsResponses = 'https://github.com/sciscape/sciscape/issues?q=is%3Aissue%20in%3Atitle%20%22Data%20availability%22';
export const callSections: CallSection[] = [
  {
    id: 'data',
    title: 'Calls for data',
    audience: 'Existing records and access',
    intro:
      'Do you hold these measurements, know where to find them, or have permission to analyze them? Respond with the fields and coverage available, or an archive link. You do not need to make the records public.',
    items: [
      {
        id: 'eeg',
        who: 'Anesthesia researchers, JSMF ACCESS investigators, or analysts authorized to work with linked clinical and EEG records.',
        reply:
          'Tell us which EEG, drug-timing and responsiveness fields you can link, which hospitals they cover, and whether they can be shared or analyzed locally. A data dictionary is enough for a first reply.',
        action: 'Offer EEG data or an access route',
        title: 'EEG recordings linked to anesthesia and responsiveness',
        field: 'Physiology',
        status: 'Access check · Existing request',
        question:
          'Does electroencephalography (EEG) improve five-minute responsiveness predictions beyond drug timing and patient characteristics in a hospital excluded from training?',
        finding:
          'A published protocol specifies the test, but the linked records still need an availability check. The JSMF ACCESS release offers raw EEG separately on request.',
        rationale:
          'External validation would test whether EEG adds predictive information beyond drug timing and whether that contribution persists across hospitals.',
        needs: [
          'Raw frontal EEG or timestamped short-window EEG power, linked to the time sevoflurane stopped and recorded drug doses.',
          'Every scheduled responsiveness check, including nonresponses, with times and scores; basic patient characteristics and a coded hospital identifier.',
          'A common clock and data dictionary linking these records for the same patients.',
        ],
        first:
          'Ask the authorized data holder which fields can be linked and whether the analysis can run locally. Data harmonization and preparation of the prespecified analysis can proceed once the available fields are known.',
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
        id: 'antenatal-treatment',
        title: 'Antenatal test, treatment and delivery dates from the same pregnancies',
        field: 'Maternal health',
        status: 'Linked records · December 7 review',
        who: 'Kinshasa and Lusaka trial investigators, antenatal clinic data teams, and analysts authorized to link treatment, referral and delivery records.',
        reply:
          'Describe the clinics and completed period covered, which dates can be linked, and whether follow-up contacts are recorded. A field list or a locally produced coverage table is enough; please do not send patient records.',
        action: 'Offer linked treatment records',
        question:
          'When same-day treatment improves, does treatment also finish earlier before delivery, and what happens in routine care without research-team tracing?',
        finding:
          'A new audit of a 26-clinic syphilis trial bounds eventual documented treatment in the comparison arm at at least 91.7%, compared with 53.9% at the first visit. Later treatment was documented after trial follow-up. These counts do not establish timely course completion or birth outcomes.',
        rationale:
          'Dated records would distinguish faster care from additional care and help assess whether funding should prioritize same-day delivery, patient tracing or referral completion.',
        needs: [
          'For all first-positive pregnancies at specified clinics in one completed period: test date, actual drug administrations and delivery date, linked by a coded pregnancy identifier.',
          'Receiving-clinic treatment after referral, recorded course completion, and dates of tracing contacts; retain unresolved transfers and missing histories.',
          'Clinic identifiers and trial assignment where relevant. For a routine-care comparison, describe follow-up practices and available stock records for the same period.',
        ],
        first:
          'Inspect the existing Mendeley trial release and its dictionary before requesting another export. Ask holders only for missing date fields or links to referral and delivery records. Establish whether a routine-care cohort has comparable ascertainment; the published aggregate counts cannot answer that question.',
        deliver:
          'An availability table, then distributions of time from diagnosis to first dose and course completion relative to delivery, with unresolved histories reported separately. Define completion and follow-up rules before comparing clinics.',
        boundary:
          'The 91.7% bound is arithmetic from published totals, not a cluster-adjusted treatment effect. Observational routine-care comparisons cannot isolate the effect of tracing, and eventual treatment does not establish prevention of congenital infection. This requests existing records, not recruitment.',
        sources: [
          {
            title: 'Audit of later treatment after trial follow-up',
            url: paper('9cbf8935f869688dda55765537a7d1f8ee39b94ce855e1e2d6e410b18433fc42'),
          },
          { title: 'Original cluster-randomized trial', url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC6465956/' },
          { title: 'Existing trial data and dictionary', url: 'https://data.mendeley.com/datasets/gmxhvp9n88/2' },
        ],
      },
      {
        id: 'infant-treatment',
        title: 'Infant treatment records after syphilis referrals in Blantyre',
        field: 'Neonatal health',
        status: 'Receiving-service records · December 7 review',
        who: 'Maternity and neonatal data teams at Mpemba, Zingwangwa, South Lunzu, Bangwe and their receiving services, including Queen Elizabeth Central Hospital.',
        reply:
          'Tell us whether referral records can be linked to dated infant drug administrations and course completion. Name the facilities and period covered; an authorized local analysis or aggregate linkage report is welcome.',
        action: 'Offer referral and treatment linkage',
        question:
          'How often does a recommendation for infant treatment lead to a documented completed course, including when maternal treatment is missing from the originating record?',
        finding:
          'A new audit finds that one route to “effective clinical coverage” in a Blantyre survey uses an infant treatment recommendation alongside documented maternal treatment. The published postnatal questionnaire records the recommendation, but not infant drug administration. The resulting error in care-delivery coverage could go in either direction.',
        rationale:
          'A linked cohort would distinguish missed care from missing referral feedback, giving maternity and neonatal services different, actionable targets for improvement.',
        needs: [
          'All liveborn infants of antenatal-positive women at the named clinics during a recent completed quarter, linked to maternal test and dose histories; identify each infant in multiple births and report stillbirths separately.',
          'Referral destination and date, actual infant drug administration dates and course completion at the originating or receiving service, including infants returning from home.',
          'Records with no maternal doses documented, uncompleted referrals and unresolved linkage, alongside the records that successfully match.',
        ],
        first:
          'Check which identifiers can be linked locally. Verify that the procedure recovers a known dose given elsewhere but absent from the originating record before treating a failed match as evidence of missed care.',
        deliver:
          'An aggregate flow from eligible infants to recommendations, first administrations, completed courses and unresolved histories, with a comparison against the published coverage definition.',
        boundary:
          'The source tests five synthetic records; it does not estimate how often misclassification occurred. A blank field is not proof that an infant went untreated. Record linkage alone does not establish an effect on congenital syphilis outcomes.',
        sources: [
          { title: 'Blantyre coverage-definition audit', url: paper('921f17c451227d99625ede6ecf65b5fcd87b1195c1633b215fbcc453f6d70bd0') },
          { title: 'Original coverage study', url: 'https://doi.org/10.1097/OLQ.0000000000002359' },
          { title: 'Published questionnaires: postnatal questions 4–6', url: 'https://links.lww.com/OLQ/B382' },
        ],
      },
      {
        id: 'radio-infrared',
        title: 'Historical radio-burst times during specific SPHEREx exposures',
        field: 'Astronomy',
        status: 'Archive coverage check · December 7 review',
        who: 'CHIME/FRB data holders, teams that retained its public alerts, and radio observers with burst logs for the repeaters in the source paper.',
        reply:
          'Offer an archive link or describe the dates, sources and timing fields your logs cover. The smallest useful contribution is a match check against the paper’s exposure list; raw telescope recordings are not required.',
        action: 'Offer burst logs or an archive match',
        question:
          'Did a fast radio burst occur while SPHEREx was exposing the same sky position, allowing a simultaneous near-infrared measurement?',
        finding:
          'The search found no simultaneous exposure among its compiled public bursts. It supplies 2,207 source–exposure pairs for 72 repeaters in CHIME’s approximate beam, but did not retrieve the historical CHIME real-time alert stream.',
        rationale:
          'A verified overlap would permit a search for infrared emission during a radio burst. Post-burst images cannot test the same short-lived emission; even a usable upper limit needs confirmed overlap and adequate sensitivity.',
        needs: [
          'Burst arrival times and source positions for 24 April 2025–24 October 2026, or a match against files/chime_lobe_exposures.csv in the paper’s bundle.',
          'Timing uncertainties, time standard, reference frequency and dispersion correction; localization uncertainties and event identifiers.',
          'Observing intervals, gaps and detection thresholds where available, so an absent alert is distinguishable from a period without usable radio coverage.',
        ],
        first:
          'Check how much history the public GCN CHIME stream and existing alert archives retain. Request holder-supplied logs only for gaps. Match times, positions and actual radio coverage before measuring infrared flux; freeze the detection rule before inspecting matched images.',
        deliver:
          'A coverage and coincidence table. For verified overlaps, calibrated infrared measurements or fluence limits accounting for exposure duration, with time-shifted and nearby-position controls.',
        boundary:
          'Public-stream availability is confirmed; complete historical coverage is not. The paper’s estimate of roughly 1.2 overlaps is conditional on a representative burst rate, not a predicted detection count. No overlap would not constrain infrared emission, and an infrared limit may still be too weak to distinguish models.',
        sources: [
          {
            title: 'SPHEREx and radio-burst coverage census',
            url: paper('fa6bb440ccb88076ca5ff6565c48cce710a440485f7ffd3fd55e9d8996b4adb1'),
          },
          { title: 'CHIME alerts on GCN', url: 'https://gcn.nasa.gov/missions/chime' },
          { title: 'GCN archive documentation', url: 'https://gcn.nasa.gov/docs/notices/archive' },
        ],
      },
      {
        id: 'moonlight',
        who: 'Researchers with ZTF difference-image forced-photometry access or existing measurements for the targets in the source paper.',
        reply:
          'Tell us whether you can retrieve the target list’s flux measurements and uncertainties, which epochs are covered, and any access restrictions. You can also point us to an existing archive.',
        action: 'Offer photometry or archive access',
        title: 'ZTF forced-photometry measurements for a fixed target list',
        field: 'Astronomy',
        status: 'Access check · Landscape 2',
        question:
          'Do the reported 29–30 day periods persist when flux is measured at fixed positions, including epochs below the detection threshold?',
        finding:
          'A frozen Moon-phase control removed many faint periodicity claims in the Zwicky Transient Facility (ZTF) catalogue. The audit used direct-image light curves; difference-image forced photometry remains an untested check.',
        rationale:
          'Testing a separate photometric measurement would help distinguish lunar contamination from intrinsic stellar variability before applying the control more widely.',
        needs: [
          'Difference-image forced-photometry fluxes and uncertainties at every available epoch for the paper’s frozen target list, including faint and negative fluxes.',
          'Observation times, filters, quality flags and reference-image identifiers; retain bright-star and neighboring-period controls from the audit.',
        ],
        first:
          'Check whether an authorized ZTF forced-photometry user can retrieve the frozen targets, and which epochs are available. The target list and analysis can be prepared computationally; archive access may require an account.',
        deliver:
          'An availability table, then a paired comparison against the original light curves using frozen selection rules and injected-signal recovery.',
        boundary:
          'Removing detection-limit bias does not guarantee that crowding or reference-image bias disappears. The original audit sampled 881 of 77,230 entries in its period range; do not extrapolate a rejection rate to the full catalogue yet.',
        sources: [{ title: 'Frozen Moon-phase control', url: paper('d3633f474aca351565d30ac84a57cfdd48843c8f0da4882e5ecf29b4c1756c97') }],
      },
      {
        id: 'black-hole',
        who: 'Observers and archive users with spectra or calibrated radial velocities for Gaia-BHOI-123.',
        reply:
          'Send an archive link or a list of observation dates, instruments and measurement uncertainties. If you can provide observing time, describe the available setup; existing phase coverage must be checked before planning new observations.',
        action: 'Offer spectra or an observing setup',
        title: 'Spectra or radial velocities for Gaia-BHOI-123',
        field: 'Astronomy',
        status: 'Archive check first · Landscape 2',
        question:
          'Is the radial-velocity semi-amplitude of Gaia-BHOI-123 consistent with the measured 25.5 km/s or the roughly 83 km/s implied by its astrometric orbit?',
        finding:
          'The source paper finds that the two orbit estimates disagree. It cannot determine which is wrong and predicts that independent velocities will favor the smaller amplitude.',
        rationale:
          'Independent velocities would test the interpretation of a candidate in the debated neutron-star/black-hole mass gap and assess an orbit-consistency criterion for other binary systems.',
        needs: [
          'Dated, calibrated radial velocities and uncertainties for Gaia-BHOI-123 (DR4 source 6907829587034411520; RA 308.24738°, Dec −6.90426°) across its approximately 125-day orbit, with instrument identifiers and velocity zero-point information.',
          'Existing spectra and their observation times, if velocities have not yet been extracted.',
        ],
        first:
          'Search archived spectroscopy, propagate the published orbital uncertainties and identify missing orbital phases. Request observing time only if archives cannot distinguish the alternatives.',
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
    title: 'Experimental setups and expertise',
    audience: 'Simulation and pilot design',
    intro:
      'If your lab can collect the measurements, or you can improve the proposed design, describe what you can offer. Model checks and a pilot plan come before new recruitment.',
    items: [
      {
        id: 'vision',
        who: 'Vision researchers with a controlled visual-stimulus setup, or expertise in perceptual modeling and experiment design.',
        reply:
          'Describe the stimulus-control and response-recording setup you can provide, or a specific design concern you can help resolve. The first contribution is a feasibility discussion, not participant recruitment.',
        action: 'Offer a setup or design advice',
        title: 'A vision laboratory to assess and pilot a perception experiment',
        field: 'Perception',
        status: 'Design check before a pilot',
        question:
          'At the same final contrast, does approaching from a brighter or dimmer target change sensory evidence or only the reporting threshold?',
        finding:
          'Both explanations fit the existing reports. A proposed experiment pairs forced-choice discrimination with visibility reports to try to distinguish them.',
        rationale:
          'Paired discrimination and visibility responses could distinguish a change in sensory evidence from a change in reporting criterion, which visibility reports alone cannot resolve.',
        needs: [
          'Trial-level stimulus timing, contrast and approach direction; a forced-choice response and visibility report three seconds after reaching the same target contrast.',
          'Participant screening measurements and trial identifiers, so selection effects and response noise can be modeled.',
        ],
        first:
          'Simulate noisy screening and alternative sensory models. A vision lab can then assess feasibility and run a small pilot if the predictions remain distinguishable.',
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
  {
    id: 'analysis',
    title: 'Compute and analysis',
    audience: 'Computational studies',
    intro:
      'The recordings already exist for these requests. Contribute compute, analysis or methodological expertise to test the proposed explanations.',
    items: [
      {
        id: 'decoder',
        who: 'Researchers who can run neural-decoding analyses, provide compute access, or help design a valid transfer test.',
        reply:
          'Describe the analysis you can undertake, the compute you can offer, or a methodological issue that needs resolving. Public recordings already exist; the first task is to reproduce the baseline and positive control.',
        action: 'Offer compute or analysis',
        title: 'Cross-participant neural decoding beyond a direction template',
        field: 'Brain–computer interfaces',
        status: 'Analysis proposal · Landscape 2',
        question: 'Does neural activity from other participants improve cursor decoding beyond predictions based on target direction?',
        finding:
          'Across five BrainGate participants, transferred decoders matched a simple direction template. The paper’s positive control also exposed limits in that decoding test; it does not establish that people share no useful neural structure.',
        rationale:
          'Separating shared neural information from task structure would clarify whether cross-participant training improves decoding beyond a task-only baseline.',
        needs: [
          'The public BrainGate sessions used in the paper: neural activity, target labels, cursor trajectories and trial times.',
          'A common evaluator with matched time bins and reaction-time assumptions, a direction-only baseline, and separate development and confirmation sessions.',
        ],
        first:
          'Reproduce the template comparison and same-person positive control. Check whether the released trajectories support a test of trial-to-trial deviations from the template; specify the test before examining confirmation outcomes.',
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
        who: 'Researchers familiar with fMRI preprocessing or masked models, and contributors able to run controlled reconstruction experiments.',
        reply:
          'Offer access to a documented preprocessing pipeline, compute for the comparison, or help auditing the masking code. Identify the model or pipeline you can test; this request can begin with public data.',
        action: 'Offer compute or pipeline expertise',
        title: 'Interpolation and target leakage in masked fMRI reconstruction',
        field: 'Functional MRI',
        status: 'Analysis proposal · New on 5 December',
        question: 'Do visible interpolated samples retain information from targets withheld during functional MRI (fMRI) model training?',
        finding:
          'In two held-out ReadyNeuro runs, masking after cubic upsampling reduced a simple predictor’s error by about 86%. A white-noise control did the same. No trained model or published benchmark was evaluated.',
        rationale:
          'This comparison would test whether reconstruction error reflects predictive information in brain signals or target information retained during preprocessing.',
        needs: [
          'The released preprocessing and model masking code, including temporal patch sizes and visible context.',
          'Matched source scans and processed arrays, with acquisition times, resampling settings and source versions. Check public OpenNeuro records first.',
        ],
        first:
          'Check whether the model’s visible samples depend on withheld targets through interpolation. Compare masking before and after resampling of the same acquired samples. Hold the predictor and visible timestamps fixed.',
        deliver:
          'A reproducible preprocessing test with white-noise and acquired-grid controls. If visible samples retain target information, compare reconstruction loss under the model’s actual masking scheme.',
        boundary:
          'A nearby interpolated value is not proof of leakage in every masking scheme. The source paper uses a two-second-grid proxy, not unprocessed MRI; request paired intermediate exports only if public sources cannot reconstruct the relevant steps.',
        comparison: {
          title: 'Proposed masking-order comparison',
          paths: [
            { label: 'A', steps: ['Withhold acquired targets', 'Interpolate', 'Reconstruct targets'] },
            { label: 'B', steps: ['Interpolate all samples', 'Mask targets', 'Reconstruct targets'] },
          ],
          note: 'Score the same acquired targets in both branches. Keep the predictor and visible timestamps fixed. This schematic describes the proposed test, not a result from a trained model.',
        },
        sources: [
          { title: 'Mask order and reconstruction error', url: paper('8fb50d8c49539cd4fb66d65e4531e773c32bbaf8ec43bc77431b26e51ebb8dcd') },
          { title: 'Earlier acquired-grid curvature test', url: paper('1179dc20e4b7fed382256b59dda9fe951db50910be75fe6d973bc66fb16c045a') },
        ],
      },
    ],
  },
];
export const selectionIntro =
  'Selection prioritized competing explanations, feasible tests and consequences for measurement or interpretation. These follow-ups are editorial proposals based on the linked papers. They have not been independently validated for this page, and their authors have not committed to participating. The initial review covered Landscape issue 2, the latest 100 catalog entries available on 5 December (Pacific time), and the earlier calls. The 7 December update screened 128 subsequently admitted records and examined selected full papers and original data sources. Public-data checks remain explicit where archive coverage is unresolved; this is not an exhaustive catalog audit.';
export const deferredCalls = [
  {
    title: 'Optical measurements before nova AT 2026hnf erupted',
    reason:
      'Check ASAS-SN and ATLAS forced-photometry services for 14–24 March 2026 before asking for new data. The proposed infrared precursor has unresolved blending and color. A missing observation in the paper is not evidence that the public services lack it.',
    url: paper('b27da32b091af97cea33538ba2d973555a3934801ecc278907b4a87aee343955'),
  },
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
      'A baseline comparison can use public recordings. It remains deferred until the interpretation being tested and an independent test set are specified.',
    url: paper('a3bd63ea7f351cefe96307cdde3bb6ed452b17f2864f121ff368d3cde92477ac'),
  },
  {
    title: 'New infrared-brightening candidates',
    reason:
      'The December 5 search reports a rate limit that does not yet constrain a published prediction. The physical cause remains unresolved; a follow-up request needs a measurement that distinguishes the competing explanations.',
    url: paper('1c6b489e3f6ef0480c2ae946859db64eea40950608c4d52ff8189d324a4fcd5e'),
  },
];

export function callResponseUrl(call: ResearchCall): string {
  const url = new URL(callsResponse);
  url.searchParams.set('title', `[Data availability] ${call.title}`);
  url.searchParams.set('request', call.title);
  return url.href;
}
