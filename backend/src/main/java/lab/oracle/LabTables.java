package lab.oracle;

/** Only these two sets of SQL identifiers may be used by the experiment engine. */
enum LabTables {
    ADMIN("LAB_ORDERS", "LAB_TRIAL_IDX"),
    GUEST("LAB_GUEST_ORDERS", "LAB_GUEST_IDX");

    final String orders;
    final String index;

    LabTables(String orders, String index) {
        this.orders = orders;
        this.index = index;
    }

    String render(String template) {
        return template.replace("{orders}", orders).replace("{trial_index}", index);
    }
}
