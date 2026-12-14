# Source of the CSF withdrawal table

`nist-csf-2-withdrawal-lineage.csv` derives from the National Institute of Standards and Technology (NIST), [The NIST Cybersecurity Framework (CSF) 2.0](https://doi.org/10.6028/NIST.CSWP.29), final, 2024-02-26. The [Reference Tool](https://csrc.nist.gov/Projects/cybersecurity-framework/filters) export in `Frameworks/csf2.xlsx` says “Final” and gives 2024-09-23 as its generation date on `Introduction`. The repository records the workbook on 2025-04-21, not its retrieval date.

On 2026-08-28 Crosswalker converted the `CSF 2.0` sheet to CSV with `tools/lineage-from-csf-workbook.ts`. It kept the subcategory text, split withdrawal markers into one row per successor, generated local identifiers and retained other rows without a successor. The CSV has no metadata header beyond its column names. Keep this credit alongside it.

[NIST terms for other data and works](https://www.nist.gov/open/license#data): “Modified works should carry a notice stating that you changed the data and should note the date and nature of any such change.”
