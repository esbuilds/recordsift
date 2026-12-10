// Synthetic family for the share and export tests. Every person, place and source here is invented.
// It is a string, not a .ged file, because imported family files are git-ignored. Not imported by the app.
//
// Shape (L = possibly living on any date these tests run, D = deceased):
//   I1 Wrenna (L, start) - parents I2 Corwin (L), I3 Marisol (L)
//   I2's parents: I4 Edmund (D, 1922 to 1999), I6 Henrike (L, born about 1931, no death)
//   I3's parents: I7 Anselm (L by the rule: no birth, no death), I8 Philippa (D: burial only, undated)
//   I4's parents: I9 Tobias (D), I10 Ilse (D); I9's father I13 Matteo (D)
//   I6's parents: I11 Aksel (D, with an event dated after his death), I12 Gudrun (born 1895, no death: past 110)
//   I7's father: I14 Iker (D)
//   Second line from I9 and I10: I18 Beatrix (D) - I19 Odalys (L) - I20 Lucan (L), second cousin of I1
export const SHARE_FIXTURE_NAME = 'share-fixture.ged';

export const SHARE_FIXTURE_GED = `0 HEAD
1 SOUR RECORDSIFT-TEST
1 GEDC
2 VERS 5.5.1
2 FORM LINEAGE-LINKED
1 CHAR UTF-8
0 @S1@ SOUR
1 TITL Parish register, Harrowgate Mill (synthetic)
0 @S2@ SOUR
1 TITL Civil death index, Veldmark (synthetic)
0 @I1@ INDI
1 NAME Wrenna /Okonjo-Bly/
1 SEX F
1 BIRT
2 DATE 14 MAR 1985
2 PLAC Zennor Hollow, Cornwall
2 SOUR @S1@
1 RESI
2 DATE 2019
2 PLAC Larkspur Quay, Devon
1 FAMC @F1@
0 @I2@ INDI
1 NAME Corwin /Okonjo-Bly/
1 SEX M
1 BIRT
2 DATE 2 JUL 1955
2 PLAC Thistlewick Reach, Devon
1 FAMS @F1@
1 FAMC @F2@
0 @I3@ INDI
1 NAME Marisol /Etxeberria/
1 SEX F
1 BIRT
2 DATE 9 NOV 1957
2 PLAC Port Quillon, Biscay
1 FAMS @F1@
1 FAMC @F3@
0 @I4@ INDI
1 NAME Edmund /Okonjo-Bly/
2 SOUR @S1@
1 SEX M
1 BIRT
2 DATE 3 FEB 1922
2 PLAC Harrowgate Mill, Veldmark
2 SOUR @S1@
3 PAGE Folio 12
1 DEAT
2 DATE 21 OCT 1999
2 PLAC Harrowgate Mill, Veldmark
2 SOUR @S2@
1 FAMS @F2@
1 FAMC @F4@
0 @I6@ INDI
1 NAME Henrike /Solvang/
1 SEX F
1 BIRT
2 DATE ABT 1931
2 PLAC Fennmoor, Nordvik
1 FAMS @F2@
1 FAMC @F5@
0 @I7@ INDI
1 NAME Anselm /Etxeberria/
1 SEX M
1 OCCU Lighthouse keeper at Cape Brannoch
1 FAMS @F3@
1 FAMC @F7@
0 @I8@ INDI
1 NAME Philippa /Rennick/
1 SEX F
1 BIRT
2 DATE 1929
2 PLAC Sallow Green, Veldmark
1 BURI
2 PLAC Sallow Green churchyard, Veldmark
1 FAMS @F3@
0 @I9@ INDI
1 NAME Tobias /Okonjo-Bly/
2 SOUR @S1@
1 SEX M
1 BIRT
2 DATE 11 JUN 1890
2 PLAC Harrowgate Mill, Veldmark
2 SOUR @S1@
1 DEAT
2 DATE 1960
2 SOUR @S2@
1 FAMS @F4@
1 FAMC @F6@
0 @I10@ INDI
1 NAME Ilse /Vandermeer/
1 SEX F
1 BIRT
2 DATE 1893
2 PLAC Oude Kreek, Veldmark
2 SOUR @S1@
1 DEAT
2 DATE 1971
1 FAMS @F4@
0 @I11@ INDI
1 NAME Aksel /Solvang/
1 SEX M
1 BIRT
2 DATE 1900
2 PLAC Fennmoor, Nordvik
1 DEAT
2 DATE 1975
1 EMIG
2 DATE 1980
2 PLAC Fennmoor, Nordvik
1 FAMS @F5@
0 @I12@ INDI
1 NAME Gudrun /Lie/
1 SEX F
1 BIRT
2 DATE 1895
1 FAMS @F5@
0 @I13@ INDI
1 NAME Matteo /Okonjo-Bly/
1 SEX M
1 BIRT
2 DATE 1860
1 DEAT
2 DATE 1930
1 FAMS @F6@
0 @I14@ INDI
1 NAME Iker /Etxeberria/
1 SEX M
1 BIRT
2 DATE 1898
2 SOUR @S1@
1 DEAT
2 DATE 1944
1 FAMS @F7@
0 @I18@ INDI
1 NAME Beatrix /Okonjo-Bly/
1 SEX F
1 BIRT
2 DATE 1925
2 SOUR @S1@
1 DEAT
2 DATE 1990
2 SOUR @S2@
1 FAMC @F4@
1 FAMS @F8@
0 @I19@ INDI
1 NAME Odalys /Hartigan-Mbeki/
1 SEX F
1 BIRT
2 DATE 30 AUG 1952
2 PLAC Orrin Ferry, Veldmark
1 FAMC @F8@
1 FAMS @F9@
0 @I20@ INDI
1 NAME Lucan /Hartigan-Mbeki/
1 SEX M
1 BIRT
2 DATE 5 MAY 1983
2 PLAC Calder Sands, Veldmark
1 FAMC @F9@
0 @F1@ FAM
1 HUSB @I2@
1 WIFE @I3@
1 CHIL @I1@
0 @F2@ FAM
1 HUSB @I4@
1 WIFE @I6@
1 CHIL @I2@
0 @F3@ FAM
1 HUSB @I7@
1 WIFE @I8@
1 CHIL @I3@
0 @F4@ FAM
1 HUSB @I9@
1 WIFE @I10@
1 CHIL @I4@
1 CHIL @I18@
0 @F5@ FAM
1 HUSB @I11@
1 WIFE @I12@
1 CHIL @I6@
0 @F6@ FAM
1 HUSB @I13@
1 CHIL @I9@
0 @F7@ FAM
1 HUSB @I14@
1 CHIL @I7@
0 @F8@ FAM
1 WIFE @I18@
1 CHIL @I19@
0 @F9@ FAM
1 WIFE @I19@
1 CHIL @I20@
0 TRLR
`;

/** xrefs of the people who are possibly living under the shared rule, with the full record at hand. */
export const FIXTURE_LIVING = ['I1', 'I2', 'I3', 'I6', 'I7', 'I19', 'I20'];
/** I8 has a burial and no death event: deceased, but a PersonRef alone cannot show it. */
export const FIXTURE_BURIAL_ONLY = 'I8';
