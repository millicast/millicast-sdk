Feature: Malformed H.264 metadata does not interrupt video frames

  Scenario: An invalid SPS does not discard a valid user-unregistered SEI
    Given an H.264 frame with an invalid SPS and valid user-unregistered SEI
    When I extract H.264 metadata
    Then extraction does not throw and includes the user-unregistered content

  Scenario: A truncated SPS does not interrupt metadata extraction
    Given an H.264 frame with a truncated SPS
    When I extract H.264 metadata
    Then extraction does not throw

  Scenario: An invalid PPS does not discard a valid user-unregistered SEI
    Given an H.264 frame with an invalid PPS and valid user-unregistered SEI
    When I extract H.264 metadata
    Then extraction does not throw and includes the user-unregistered content

  Scenario: Pic timing metadata without VUI parameters does not throw
    Given an H.264 frame with an SPS without VUI parameters and pic-timing SEI
    When I extract H.264 metadata
    Then extraction does not throw

  Scenario: The receiver enqueues frames when metadata extraction fails
    Given the receiver transform is configured for H.264
    When I transform frames with malformed SPS and missing VUI parameters
    Then both frames are enqueued and the transforms resolve

  Scenario: A malformed SEI does not discard metadata from another SEI
    Given an H.264 frame with invalid pic timing and valid user-unregistered SEI
    When I extract H.264 metadata
    Then extraction does not throw and includes the user-unregistered content

  Scenario: A malformed timestamp SEI does not mislabel earlier unregistered metadata
    Given an H.264 frame with valid unregistered data followed by an invalid TIMECODE SEI
    When I extract H.264 metadata
    Then the earlier UUID and unregistered content are preserved
