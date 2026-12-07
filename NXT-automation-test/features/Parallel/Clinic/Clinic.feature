# EMPTY-STATE COPY IS ASSERTED EXACTLY, not merely "some no-data message is showing".
# Confirmed live 2026-09-05 across 20 grids: this app renders ONE empty-state component,
# a `.no-data-text` box reading "Nothing here yet." (with the full stop). The literal and
# its hook live in utils/gridContracts.data.ts; no step derives the expectation from the
# page it is asserting.
#
# SHEET DISAGREEMENT, resolved in favour of the app: source case 5036 predicts the copy
# "No available data". That string does not exist anywhere in the build. The live copy is
# asserted and the disagreement is recorded here rather than encoded as a passing check.
Feature: Clinic Management

    Background:
        Given that the admin is logged in and navigated to the Clinics Page

    @Smoke
    Scenario: Verify that the clinics list displays all core UI elements
        Then the "Clinics" heading should be visible
        And the "Add Clinic" button should be visible
        And the "Active" and "Inactive" tabs should be visible
        And the clinic search, Filters, Sort By and Export CSV controls should be visible
        And the clinic grid should be displayed
        And the total clinics count should be visible

    # The two scenarios these replaced asserted only that the clicked tab carried
    # aria-selected, which is true whether or not the grid behind it refetched - so they
    # passed on a tab strip wired to nothing. Each now reads the rows' own status column,
    # which is what source cases 5032, 5033, 4937 and 4939 actually describe.
    @Smoke
    Scenario: Verify that the Active tab is selected by default when the Clinics page loads
        Then the "Active" tab should be selected
        And every listed clinic should carry the status "Active"

    @Smoke
    Scenario: Verify that switching to the Inactive tab lists only inactive clinics
        When the admin selects the "Inactive" tab
        Then the "Inactive" tab should be selected
        And every listed clinic should carry the status "Inactive"

    @Smoke
    Scenario: Verify that an inactivated clinic is no longer listed under the Active tab
        Given the admin has created a new clinic
        When the admin opens the Inactivate dialog for the new clinic
        And the admin confirms the inactivation
        And the admin searches Clinic Name for the new clinic under the "Active" tab
        Then the clinics grid should show the empty state

    @Smoke
    Scenario Outline: Verify that admin can search clinics by "<field>"
        When the admin searches "<field>" for a value taken from the grid
        Then the source clinic should be in the results

        Examples:
            | field          |
            | ID             |
            | Clinic Name    |
            | Street Address |
            | City           |
            | State          |
            | Zip Code       |

    @Smoke
    Scenario: Verify that searching Clinic Name using a City value returns no results
        When the admin searches "Clinic Name" using a value from the "City" column
        Then the clinics grid should show the empty state

    @Smoke
    Scenario: Verify that searching Zip Code using a State value returns no results
        When the admin searches "Zip Code" using a value from the "State" column
        Then the clinics grid should show the empty state

    @Smoke
    Scenario: Verify that searching Clinic Name for a value taken from the grid returns the source clinic
        When the admin searches "Clinic Name" for a value taken from the grid
        Then the source clinic should be in the results

    @Smoke
    Scenario: Verify that clearing the clinic search restores the full clinics list
        When the admin searches "Clinic Name" for a value taken from the grid
        And the admin clears the clinic search
        Then all clinics should be listed again

    @Smoke
    Scenario: Verify that Sort By offers only ID ascending and descending
        When the admin opens the Sort By menu
        Then the Sort By menu should offer only "ID: Asc" and "ID: Desc"
        And "ID: Desc" should be the default selected sort

    @Smoke
    Scenario Outline: Verify that clinics can be sorted by ID "<direction>"
        When the admin sorts clinics by ID "<direction>"
        Then the clinics should be ordered by ID "<direction>"

        Examples:
            | direction  |
            | Ascending  |
            | Descending |

    @Smoke
    Scenario: Verify that descending clinic order is the exact reverse of ascending order
        When the admin sorts clinics by ID "Ascending"
        And the admin sorts clinics by ID "Descending"
        Then the descending order should be the exact reverse of the ascending order

    @Smoke
    Scenario Outline: Verify that filtering by "<dimension>" narrows the clinics grid
        When the admin filters by a "<dimension>" that has clinics
        Then every visible clinic row should match the selected "<dimension>"
        And at least one clinic row should be shown

        Examples:
            | dimension |
            | City      |
            | State     |

    @Smoke
    Scenario: Verify that combined City and State filters return the union of both
        When the admin filters by a City, then by a State, then by both together
        Then the combined result should equal the union of the City and State results
        And every visible clinic row should match the selected City or State

    @Smoke
    Scenario: Verify that filtering by City and State with no matching clinics shows the empty state
        When the admin filters by a City and a State that have no clinics
        Then the clinics grid should show "Nothing here yet."

    @Smoke
    Scenario Outline: Verify that searching the "<dimension>" filter for a partial term lists only matching options
        When the admin opens the "<dimension>" filter
        And the admin searches the "<dimension>" filter for a partial term
        Then only "<dimension>" options containing the searched term should be listed

        Examples:
            | dimension |
            | City      |
            | State     |

    @Smoke
    Scenario Outline: Verify that searching the "<dimension>" filter for a non-matching term shows no results
        When the admin opens the "<dimension>" filter
        And the admin searches the "<dimension>" filter for "<noMatchTerm>"
        Then the "<dimension>" filter should show "No search results found"

        Examples:
            | dimension | noMatchTerm            |
            | City      | zzqx-no-such-city-42   |
            | State     | zzqx-no-such-state-42  |

    @Smoke
    Scenario Outline: Verify that exporting the clinics list downloads only the "<scope>" records
        When the admin narrows the clinics list by "<scope>"
        And the admin exports the clinics list as CSV
        Then a valid CSV file named "NXTSTIM.csv" should be downloaded
        And the CSV should contain the same columns as the grid
        And the CSV should not contain a Monitoring Metrics column
        And the CSV record count should equal the displayed clinics count
        And every exported record should match the clinic shown in the grid

        Examples:
            | scope                 |
            | all displayed         |
            | a search              |
            | a filter              |
            | a search and a filter |

    @Smoke
    Scenario: Verify that searching for a non-existent clinic ID shows the empty state
        When the admin searches "ID" for "99999999"
        Then the clinics grid should show the empty state

    @Smoke
    Scenario: Verify that exporting when no clinics match downloads a header-only CSV
        When the admin searches "ID" for "99999999"
        And the admin exports the clinics list as CSV
        Then a valid CSV file named "NXTSTIM.csv" should be downloaded
        And the CSV should contain the column headers but no data records

    @Smoke
    Scenario: Verify that the Add Clinic wizard opens on step 1 with the Next button disabled
        When the admin opens the Add Clinic wizard
        Then the Add Clinic wizard should be on step 1
        And the Next button should be disabled

    @Smoke
    Scenario: Verify that the Add Clinic wizard's Next button stays disabled with only a clinic name filled
        When the admin opens the Add Clinic wizard
        And the admin fills the clinic profile with name "Only Name" contact "" email "" phone ""
        Then the Next button should be disabled

    @Smoke
    Scenario: Verify that the Add Clinic wizard's Next button is enabled once Step 1 is fully valid
        When the admin opens the Add Clinic wizard
        And the admin fills the clinic profile with name "Only Name" contact "" email "" phone ""
        And the admin fills the clinic profile with a valid name, contact, email and phone
        Then the Next button should be enabled

    @Smoke
    Scenario Outline: Add Clinic Step 1 stays invalid for a malformed contact email "<email>"
        When the admin opens the Add Clinic wizard
        And the admin fills the clinic profile with name "QA Neg Clinic" contact "QA Tester" email "<email>" phone "3105648721"
        Then the Next button should be disabled

        Examples:
            | email        |
            | plainaddress |
            | user@        |
            | @domain.com  |
            | user@domain  |
            | user@.com    |

    @Smoke
    Scenario: Verify that "Same as Clinic Profile" copies the contact email into the billing email
        When the admin opens the Add Clinic wizard
        And the admin fills the clinic profile with a valid name, contact, email and phone
        And the admin proceeds to the billing step
        And the admin enables "Same as Clinic Profile"
        Then the billing email should match the contact email

    @Smoke
    Scenario: Verify that going back from the billing step retains the Step 1 data
        When the admin opens the Add Clinic wizard
        And the admin fills the clinic profile with name "QA Clinic" contact "QA Tester" email "qa.valid@bytecorp.io" phone "3105648721"
        And the admin proceeds to the billing step
        And the admin goes back to the previous step
        Then the Add Clinic wizard should be on step 1
        And the clinic name field should retain "QA Clinic"

    @Smoke
    Scenario: Verify that "Same as Billing Details" completes the shipping step
        When the admin opens the Add Clinic wizard
        And the admin fills the clinic profile with a valid name, contact, email and phone
        And the admin proceeds to the shipping step
        And the admin enables "Same as Billing Details"
        Then the Add Clinic wizard should be on step 3
        And the Add Clinic button should be enabled

    @Smoke
    Scenario: Verify that closing the Add Clinic wizard with Escape discards it
        When the admin opens the Add Clinic wizard
        And the admin closes the Add Clinic wizard
        Then the Add Clinic wizard should be closed
        And the admin should still be on the Clinics page

    @Smoke
    Scenario: Verify that admin can create a new clinic through the full Add Clinic wizard
        When the admin creates a new clinic through the wizard
        Then the new clinic should appear in the Active clinics list
        And the total clinics count should increase by 1

    @Smoke
    Scenario: Verify that opening a clinic shows all detail sub-tabs
        When the admin opens the details of the first clinic
        Then the clinic detail page should be displayed
        And all clinic detail sub-tabs should be visible

    @Smoke
    Scenario Outline: Verify that the "<tab>" detail tab renders its expected controls
        When the admin opens the details of the first clinic
        And the admin opens the "<tab>" detail tab
        Then the "<tab>" tab should show its expected controls

        Examples:
            | tab            |
            | Clinic Profile |
            | Supervisor     |
            | Nurses         |
            | Patient Tags   |
            | File Vault     |
            | Billing        |

    @Smoke
    Scenario Outline: Verify that a brand-new clinic's "<tab>" tab shows an empty state
        Given the admin has a reusable test clinic open
        When the admin opens the "<tab>" detail tab
        Then the "<tab>" listing should show an empty state

        Examples:
            | tab          |
            | Supervisor   |
            | Nurses       |
            | Patient Tags |
            | File Vault   |

    @Smoke
    Scenario: Verify that admin can edit a clinic's name from the Clinic Profile tab
        Given the admin has a reusable test clinic open
        When the admin edits the clinic name to a new unique name
        Then the clinic profile should show the updated name

    @Smoke
    Scenario: Verify that admin can add a Patient Tag to a clinic
        Given the admin has a reusable test clinic open
        When the admin opens the "Patient Tags" detail tab
        And the admin adds a new patient tag
        Then the patient tag should be visible in the Patient Tags listing

    @Smoke
    Scenario: Verify that admin can delete a Patient Tag from a clinic
        Given the admin has a reusable test clinic open
        When the admin opens the "Patient Tags" detail tab
        And the admin adds a new patient tag
        And the admin deletes the patient tag
        Then the patient tag should no longer be visible in the Patient Tags listing

    @Smoke
    Scenario: Verify that admin can upload a file to a clinic's File Vault
        Given the admin has a reusable test clinic open
        When the admin opens the "File Vault" detail tab
        And the admin uploads a file
        Then the file should be visible in the File Vault listing

    @Smoke
    Scenario: Verify that admin can edit a clinic's Billing Tax ID
        Given the admin has a reusable test clinic open
        When the admin opens the "Billing" detail tab
        And the admin edits the Billing Tax ID
        Then the updated Tax ID should be saved

    @Smoke
    Scenario: Verify that the Billing tab shows its inner tabs and subscription/tax details
        When the admin opens the details of the first clinic
        And the admin opens the "Billing" detail tab
        Then the billing inner tabs should be visible
        And the billing details should show "Subscription Plan"
        And the billing details should show "Tax Status"

    @Smoke
    Scenario: Verify that the Inactivate confirmation warns the action is not reversible
        Given the admin has a reusable test clinic in the list
        When the admin opens the Inactivate dialog for the new clinic
        Then the inactivate dialog should warn the action is not reversible

    @Smoke
    Scenario: Verify that cancelling the Inactivate confirmation leaves the clinic Active
        Given the admin has a reusable test clinic in the list
        When the admin opens the Inactivate dialog for the new clinic
        And the admin cancels the inactivate dialog
        Then the new clinic should still be Active

    @Smoke
    Scenario: Verify that admin inactivates a clinic and it moves to the Inactive tab
        Given the admin has created a new clinic
        When the admin opens the Inactivate dialog for the new clinic
        And the admin confirms the inactivation
        And the admin selects the "Inactive" tab
        Then the new clinic should appear in the list
        And the new clinic should only offer the View Details action
