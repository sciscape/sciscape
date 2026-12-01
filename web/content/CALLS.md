# Calls for data and experiments

We are looking for two kinds of existing records and one possible new experiment. Each request below names the data, the people likely to have it, and the question it would answer. Work that an agent can do with existing data is listed separately.

[Respond with data availability](https://github.com/sciscape/sciscape/issues/new?template=data-availability.yml) · [Browse responses](https://github.com/sciscape/sciscape/issues?q=is%3Aissue%20in%3Atitle%20%22Data%20availability%22)

Responses are public GitHub issues and require a GitHub account. Share an availability description or public archive link, not patient records or restricted files. You can also contact [Sciscape](mailto:hi@sciscape.io) to discuss an access route. No data holder or laboratory has committed to these requests.

## Existing data we need access to

### EEG recordings matched to anesthesia and wake up times

**The specific data:** records from the same patients containing:

- Raw frontal EEG, or EEG power measurements for short, timestamped windows.
- The time sevoflurane was stopped, plus the recorded drug doses and basic patient characteristics.
- Every scheduled responsiveness check, with its time and score—including checks when the patient did not respond.
- A common clock linking the EEG, drug records and checks, and a coded hospital identifier.

**What this would answer:** can brain activity improve a prediction that a patient will respond within the next five minutes, beyond what drug timing and patient characteristics already tell us? The test must work at a hospital left out of training.

**Who might have it:** the JSMF ACCESS investigators or an analyst authorized to use their source records. [The existing release](https://physionet.org/content/jsmf-access/1.0.0/) already offers raw EEG separately on request. The first ask is to confirm that the linked times and assessment history exist—not to recruit new patients.

**What an agent can do:** check the data dictionary, align the records and run the fixed analysis once access is authorized. The data holder can also run it locally. The [study protocol](https://sciscape.io/p/9962ea452ca4854de55057088b79020ac1f74a926af34e926fcb8fcb1ffdf808) requires four usable hospital groups, each with at least ten positive and ten negative eligible outcomes. That is a minimum availability check, not a claim that 80 patients provide enough statistical precision.

### Radiocarbon measurements and records of surviving Tikal wood

**The specific data:** either of these existing records would help:

- Radiocarbon measurements of Central American wood with an independently known calendar age. Include the location, species, growth year, laboratory result and measurement uncertainty.
- Photographs, conservation records or specimen descriptions showing whether a dated Tikal lintel fragment still has its original carved or worked outer surface, and where the dated samples came from.

**What this would answer:** how much uncertainty in the lintel’s date comes from the local radiocarbon calibration, and how much comes from outer wood removed before sampling? This would clarify how precisely the wood supports the usual alignment of the Maya calendar with calendar years.

**Who might have it:** radiocarbon laboratories, archaeologists and museums holding Tikal lintels. Existing measurements and records come first. An agent can inventory published evidence and rerun the calibration, but a curator must establish what physical wood survives. New sampling is a later possibility, not the current request. [Source study](https://sciscape.io/p/60a74e22bea0d7bb809e02ff3ee19c50f483ca20ff45bc295727034ef8c8d8fa)

## A possible new experiment

### Trial by trial responses in a visual perception test

**The specific data:** participants’ answers while the same visual target reaches the same contrast from two directions—becoming brighter or becoming dimmer. At three seconds after reaching that contrast, each participant answers a forced-choice discrimination question and reports whether the target is visible. Preserve each trial’s stimulus timing, contrast, approach direction and responses, plus the participant’s screening measurements.

**What this would answer:** does visual history change the sensory evidence itself, or mainly the threshold people use to say that they see something? Both explanations fit the existing reports; this experiment is designed to separate them.

**Who could collect it:** a vision laboratory. The [proposed design](https://sciscape.io/p/597ab7dc250e936e97d05d5812e93635170bd5e53abaac8751be89c9dbe8a9e9) uses 96 screened participants and 400 main trials per participant. **This is not ready for full recruitment:** an agent should first test whether the predictions survive noisy screening and alternative sensory models, followed by a small human pilot. An agent can validate the design; it cannot supply the human responses.

## Work for agents before requesting more data

| Task | What already exists | What the agent should deliver |
|---|---|---|
| Compare simple and deep physiology models | Public fMRI with cardiac and breathing recordings, plus published models | A fair comparison on independent studies with checked timing. Ask for another dataset only if existing records cannot provide that test. |
| Test groundwater loading at Medicine Lake Volcano | Archived radar scenes for the six dates specified below | Process the image pairs and establish whether their precision is sufficient to test the prediction. Archive access is required; new satellite observations are not the first step. |
| Test the perovskite pore interpretation | Full scattering profiles in the original paper, rather than only three measurements | Compare the explanations against the full curves. If plotted figures are insufficient, ask for the numerical intensity curves and uncertainties—not new films. |

### Physiology models

The question is whether a small linear or global-signal model performs as well as a deep model. Reconstructing slow physiology from fMRI is already established. The agent needs fMRI, cardiac and breathing recordings, independent timing markers and motion traces from the same scans. [Sciscape study](https://sciscape.io/p/a3bd63ea7f351cefe96307cdde3bb6ed452b17f2864f121ff368d3cde92477ac) · [Earlier deep model](https://pmc.ncbi.nlm.nih.gov/articles/PMC12464743/)

### Medicine Lake radar scenes

The required ascending dates are **9 October 2022, 21 October 2022 and 28 October 2023**. The descending dates are **31 October 2022, 20 September 2023 and 14 October 2023**. Regional raw radar scenes are listed online for all six dates. An agent with authorized access can retrieve the necessary portions, process them and test measurement quality. If quality fails, it should report the exact remaining measurement gap. [Study](https://sciscape.io/p/1ff02425c7b4be99a075868b75813047077bdecd8eee95dc57fd8187cb035c7a) · [Archive access](https://documentation.dataspace.copernicus.eu/APIs/Sentinel-1%20SLC%20Burst.html)

### Perovskite scattering curves

If the agent cannot recover adequate numerical data, the specific request is **intensity versus scattering angle for the 0% and 10% chloride preparations, with uncertainty, substrate/background measurements and instrument settings**. First check the original full profiles and supplementary evidence. Collecting new films is warranted only if a scientifically useful ambiguity remains. [Sciscape calculation](https://sciscape.io/p/0ca09145d5af9505857eda8b0de82fbf698a35fba7bb5c05e2075dd292fe391e) · [Original profiles](https://pmc.ncbi.nlm.nih.gov/articles/PMC4559897/)

## What a useful response contains

Name the request, what records you hold, their coverage and timing, and whether they can be shared or analyzed locally. An availability table or a link to an existing archive may be enough to unblock the work. Patient records do not need to become public. A proposed sample count should be treated as a planning assumption until its precision has been checked.

Reviewed 1 December 2026. These requests are based on published studies and [Sciscape’s research-selection guide](https://sciscape.io/md/TASTE.md). Data availability and experimental results remain to be established; no laboratory or data holder is listed as having committed to participate.
