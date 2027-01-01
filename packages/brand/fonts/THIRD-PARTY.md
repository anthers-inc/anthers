# Third-Party Fonts

The brand's web faces, vendored here as the four cuts the server-rendered creator card needs: the latin and latin-ext WOFF2 subsets of **Fraunces** (normal, weight 300–900) and **Nunito Sans** (normal, weight 200–1000). They are copies of the same files in `apps/web/public/fonts/` (kept there for the browser's unicode-range split), and they are **not** covered by the repository's Apache-2.0 license — all are under the **SIL Open Font License 1.1**, whose text is in `OFL-1.1.txt` beside them.

| Family | Copyright | Upstream |
|---|---|---|
| **Fraunces** | Copyright 2020 The Fraunces Project Authors | [Undercase Type](https://github.com/undercasetype/Fraunces) |
| **Nunito Sans** | Copyright 2016 The Nunito Sans Project Authors | [Fonthausen](https://github.com/Fonthausen/NunitoSans) |

The API image carries no browser font loader and no guarantee of system fonts, so the creator card draws these files directly as SVG paths.
