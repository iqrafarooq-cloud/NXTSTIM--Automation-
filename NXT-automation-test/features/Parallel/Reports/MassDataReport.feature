Feature: Mass Data Report



    Background:
        Given that the admin is logged in and navigated to the Reports Page

    # ==========================================================================
    # Access, and the controls before a report exists
    # ==========================================================================

    @Smoke
    Scenario: Verify that the admin can open the Mass Data Report from the Reports dashboard
        When the admin opens the Mass Data Report
        Then the Mass Data Report page should be shown
        And the Mass Data Report should show the empty state "Nothing here yet. Select the above options to generate report."
        And the Mass Data Report search, Filters and Export CSV should be "hidden"

    @Smoke
    Scenario Outline: Verify that Generate Report is <state> with <selection> selected
        When the admin opens the Mass Data Report
        And the admin makes the Mass Data Report selection "<selection>"
        Then the Mass Data Report Generate Report button should be "<state>"

        Examples:
            | selection                                     | state    |
            | nothing                                       | disabled |
            | a clinic only                                 | disabled |
            | a month only                                  | disabled |
            | a clinic and a month                          | enabled  |
            | a clinic and a month, then the clinic removed | disabled |

    # ==========================================================================
    # The generated report
    # ==========================================================================

    @Smoke
    Scenario: Verify that the admin can generate the Mass Data Report for a clinic and a month
        When the admin generates the Mass Data Report for "the mass data clinic" for "the mass data month"
        Then the Mass Data Report request should cover "the mass data month" for 1 clinic(s)
        And the Mass Data Report should show exactly what the server returned
        And the Mass Data Report search, Filters and Export CSV should be "shown"

    @Smoke
    Scenario: Verify that the Mass Data Report shows its default columns
        When the admin generates the Mass Data Report for "the mass data clinic" for "the mass data month"
        Then the Mass Data Report should show its default columns with a View Report icon on every row

    @Smoke
    Scenario: Verify that the Mass Data Report lists the patients of every selected clinic and no other
        When the admin generates the Mass Data Report for "the mass data clinic, the mass data second clinic" for "the multi clinic mass data month"
        And the admin shows 100 rows per page of the Mass Data Report
        Then the Mass Data Report request should cover "the multi clinic mass data month" for 2 clinic(s)
        And the Mass Data Report should list patients
        And every Mass Data Report row should belong to the selected clinics

    @Smoke
    Scenario: Verify that the Source column identifies Web App, EcoAI and Track data
        When the admin generates the Mass Data Report for "the mass data clinic" for "the mass data month"
        Then the Source column should identify "Web App, Eco AI, Track" for the mass data reference patient

    @Smoke
    Scenario: Verify that a month with no patients shows the no-data state
        When the admin generates the Mass Data Report for "the mass data clinic" for "the empty mass data month"
        Then the Mass Data Report should show the empty state "Nothing here yet."

    # ==========================================================================
    # Filters
    # ==========================================================================

    @Smoke
    Scenario: Verify that the Mass Data Report filters by the selected clinics and by source
        When the admin generates the Mass Data Report for "the mass data clinic, the mass data second clinic" for "the multi clinic mass data month"
        Then the Mass Data Report Filters should offer the selected clinics and every source, none ticked

    @Smoke
    Scenario Outline: Verify that the admin can filter the Mass Data Report by the Source "<source>"
        When the admin generates the Mass Data Report for "the mass data clinic, the mass data second clinic" for "the multi clinic mass data month"
        And the admin shows 100 rows per page of the Mass Data Report
        And the admin filters the Mass Data Report by Source "<source>"
        Then every Mass Data Report row should carry the Source "<source>"

        Examples:
            | source  |
            | Eco AI  |
            | Track   |
            | Web App |

    @Smoke
    Scenario: Verify that the admin can narrow the Mass Data Report to one clinic with the Clinic Name filter
        When the admin generates the Mass Data Report for "the mass data clinic, the mass data second clinic" for "the multi clinic mass data month"
        And the admin shows 100 rows per page of the Mass Data Report
        And the admin filters the Mass Data Report by Clinic Name "the mass data second clinic"
        Then every Mass Data Report row should belong to the selected clinics

    # ==========================================================================
    # Search
    # ==========================================================================

    @Smoke
    Scenario: Verify that the Mass Data Report search offers the fields the build ships
        When the admin generates the Mass Data Report for "the mass data clinic" for "the mass data month"
        Then the Mass Data Report search should offer the fields the build ships, Clinic Name selected

    @Smoke
    Scenario Outline: Verify that the Mass Data Report supports searching by <field>
        When the admin generates the Mass Data Report for "the mass data clinic" for "the mass data month"
        Then the Mass Data Report should support searching by "<field>"

        Examples:
            | field        |
            | Clinic Name  |
            | Username     |
            | Patient ID   |
            | Phone Number |

    @Smoke
    Scenario Outline: Verify that searching the Mass Data Report by <field> finds the patient
        When the admin generates the Mass Data Report for "the mass data clinic, the mass data second clinic" for "the multi clinic mass data month"
        And the admin shows 100 rows per page of the Mass Data Report
        Then searching the Mass Data Report by "<field>" should find the mass data reference patient in every variant

        Examples:
            | field       |
            | Username    |
            | Patient ID  |
            | Clinic Name |

    @Smoke
    Scenario: Verify that Mass Data Report searches matching nothing show the no-data state
        When the admin generates the Mass Data Report for "the mass data clinic, the mass data second clinic" for "the multi clinic mass data month"
        Then these Mass Data Report searches should find nothing:
            | field        | term                       |
            | Username     | zz-no-such-patient-zz      |
            | Username     | %                          |
            | Username     | _                          |
            | Username     | '; DROP TABLE patients; -- |
            | Username     | <script>alert(1)</script>  |
            | Patient ID   | 999999999                  |
            | Patient ID   | abc                        |
            | Clinic Name  | Zz No Such Clinic Zz       |
            | Phone Number | 0000000000000              |

    # ==========================================================================
    # Pagination
    # ==========================================================================

    @Smoke
    Scenario: Verify that the Mass Data Report offers the standard page sizes
        When the admin generates the Mass Data Report for "the mass data clinic, the mass data second clinic" for "the multi clinic mass data month"
        Then the Mass Data Report should offer the standard rows per page, 10 selected

    @Smoke
    Scenario: Verify that the admin can page through the whole Mass Data Report
        When the admin generates the Mass Data Report for "the mass data clinic, the mass data second clinic" for "the multi clinic mass data month"
        And the admin pages through the whole Mass Data Report
        Then the Mass Data Report pages together should hold every reported patient once

    # ==========================================================================
    # Patient Details drawer
    # ==========================================================================

    @Smoke
    Scenario: Verify that View Report opens the patient's details with its header
        When the admin generates the Mass Data Report for "the mass data clinic" for "the mass data month"
        And the admin opens the Patient Details of the mass data reference patient
        Then the Patient Details header should show the patient's name, gender, clinic, email, phone number, onboarding date and source pills
        And the Patient Details should hold the Web Application, EcoAI and Track sections, all collapsed

    @Smoke
    Scenario Outline: Verify that the Patient Details <section> section shows the build's columns and the server's data
        When the admin generates the Mass Data Report for "the mass data clinic" for "the mass data month"
        And the admin opens the Patient Details of the mass data reference patient
        Then the "<section>" section should show the columns the build ships
        And the "<section>" section should show the server's data

        Examples:
            | section         |
            | Web Application |
            | EcoAI           |
            | Track           |

    @Smoke
    Scenario Outline: Verify that the Patient Details <section> section shows at most 6 rows and scrolls
        When the admin generates the Mass Data Report for "the mass data clinic" for "the mass data month"
        And the admin opens the Patient Details of the mass data reference patient
        Then the "<section>" section should show at most 6 rows and scroll for the rest

        Examples:
            | section |
            | EcoAI   |
            | Track   |

    @Smoke
    Scenario: Verify that the admin can collapse an expanded Patient Details section
        When the admin generates the Mass Data Report for "the mass data clinic" for "the mass data month"
        And the admin opens the Patient Details of the mass data reference patient
        And the admin toggles the "EcoAI" section of the Patient Details
        And the admin toggles the "EcoAI" section of the Patient Details
        Then the "EcoAI" section should be "collapsed"

    @Smoke
    Scenario: Verify that expanding a Patient Details section collapses the one open before it
        When the admin generates the Mass Data Report for "the mass data clinic" for "the mass data month"
        And the admin opens the Patient Details of the mass data reference patient
        And the admin toggles the "EcoAI" section of the Patient Details
        And the admin toggles the "Track" section of the Patient Details
        Then only the "Track" section should be expanded

    @Smoke
    Scenario: Verify that a Patient Details section without data says so
        When the admin opens the Patient Details of a patient with "RPM with EcoAI data"
        Then every Patient Details section the server has no data for should say "No data available"

    @Smoke
    Scenario: Verify that the admin can close the Patient Details drawer
        When the admin generates the Mass Data Report for "the mass data clinic" for "the mass data month"
        And the admin opens the Patient Details of the mass data reference patient
        And the admin closes the Patient Details drawer
        Then the Patient Details drawer should be "closed"

    # ==========================================================================
    # Export CSV
    # ==========================================================================

    @Smoke
    Scenario: Verify that the admin can export the Mass Data Report as a CSV
        When the admin generates the Mass Data Report for "the mass data clinic" for "the mass data month"
        And the admin exports the Mass Data Report CSV of the mass data reference patient
        Then the Mass Data CSV should be named for the download date
        And the Mass Data CSV should open with the source captions row and the column row the build ships

    @Smoke
    Scenario: Verify that the Mass Data CSV exports the clinics, month and patients on screen
        When the admin generates the Mass Data Report for "the mass data clinic, the mass data second clinic" for "the multi clinic mass data month"
        And the admin shows 100 rows per page of the Mass Data Report
        And the admin exports the Mass Data Report CSV
        Then the Mass Data CSV should export the report on screen

    @Smoke
    Scenario: Verify that the Mass Data CSV exports only the patients a Source filter leaves
        When the admin generates the Mass Data Report for "the mass data clinic, the mass data second clinic" for "the multi clinic mass data month"
        And the admin shows 100 rows per page of the Mass Data Report
        And the admin filters the Mass Data Report by Source "Eco AI"
        And the admin exports the Mass Data Report CSV
        Then the Mass Data CSV should export the report on screen

    @Smoke
    Scenario: Verify that the Mass Data CSV matches the patient's Patient Details data point for data point
        When the admin generates the Mass Data Report for "the mass data clinic" for "the mass data month"
        And the admin opens the Patient Details of the mass data reference patient
        And the admin closes the Patient Details drawer
        And the admin exports the Mass Data Report CSV of the mass data reference patient
        Then the Mass Data CSV should hold every EcoAI and Track data point the mass data reference patient's Patient Details show, and no other

    @Smoke
    Scenario Outline: Verify that the Mass Data CSV exports EcoAI data correctly mapped for a patient with <profile>
        When the admin exports the Mass Data Report of a patient with "<profile>"
        Then the Mass Data CSV should export Session Duration in minutes, a Profile Type and a Service name for every EcoAI data point

        Examples:
            | profile                       |
            | RTM with EcoAI and Track data |
            | RPM with EcoAI data           |

    @Smoke
    Scenario Outline: Verify that the Mass Data CSV groups rows by the rule for a patient with <profile>
        When the admin exports the Mass Data Report of a patient with "<profile>"
        Then the picked patient's CSV rows should follow its program's row-grouping rule

        Examples:
            | profile                       |
            | RTM with EcoAI and Track data |
            | RPM with EcoAI data           |
            | PCM, CCM or BHI               |

    @Smoke
    Scenario Outline: Verify that the Mass Data CSV puts a data point only under the program it was logged against, for a patient with <profile>
        When the admin exports the Mass Data Report of a patient with "<profile>"
        Then each of the picked patient's data points should appear under one program only
        And the picked patient's CSV rows should match its Patient Details

        Examples:
            | profile                       |
            | RTM with EcoAI and Track data |
            | RPM with EcoAI data           |

    # ==========================================================================
    # Side navigation keeps the report (tab-state story, Reports half)
    # ==========================================================================

    @Smoke
    Scenario Outline: Verify that the generated Mass Data Report and its filter survive switching to <module>
        When the admin generates the Mass Data Report for "the mass data clinic, the mass data second clinic" for "the multi clinic mass data month"
        And the admin filters the Mass Data Report by Source "Eco AI"
        And the admin switches to "<href>" in the side navigation and back to Reports
        Then the generated Mass Data Report should still be shown
        And the Mass Data Report should have been generated for "the multi clinic mass data month"
        And the Mass Data Report Source filter should still have "Eco AI" ticked

        Examples:
            | module     | href        |
            | Monitoring | /monitoring |
            | Invoices   | /invoices   |
            | Clinics    | /clinics    |
            | Patients   | /patients   |
            | Users      | /users      |

    @Smoke
    Scenario: Verify that clicking Reports while viewing the Mass Data Report returns to the Reports dashboard
        When the admin generates the Mass Data Report for "the mass data clinic" for "the mass data month"
        And the admin clicks Reports in the side navigation
        Then the Reports dashboard should be shown
