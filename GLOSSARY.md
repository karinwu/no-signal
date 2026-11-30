# No-Signal

An offline map for looking down from a plane window: terrain, water, and land patterns along a flight, with no roads or street names.

## Route

**Origin** / **Destination**:
The airports where a **Route** starts and ends.
_Avoid_: From/to, departure/arrival city

**Route**:
The great-circle line between the **Origin** and the **Destination**. It approximates the real flight path, which can bend away from it.
_Avoid_: Flight path, track, flight plan

**Corridor**:
The band of ground on both sides of a **Route** that a **Strip Map** covers, 150 km wide by default.
_Avoid_: Buffer, swath, area

## Map

**Strip Map**:
The map of one **Corridor**: **Base Imagery** with **Labels** and **Pattern Notes** on top. A traveler can keep several, each named by its **Origin** and **Destination**.
_Avoid_: Map (alone), route map, tiles, trip

**Saved**:
The state of a **Strip Map** whose data is fully on the device and ready to use with no network.
_Avoid_: Downloaded, cached, offline-ready

**Overview**:
Low-detail **Base Imagery** of the whole lower 48 states that comes with every **Saved** **Strip Map**, so the ground is never blank outside the **Corridor**.
_Avoid_: Fallback layer, world map

**Travel-up**:
The default view of a **Strip Map**, rotated so the **Route** runs up the screen and the screen's left and right sides match the plane's left and right windows.
_Avoid_: Heading-up, track-up

**Base Imagery**:
Satellite imagery of the ground that forms the bottom layer of a **Strip Map**.
_Avoid_: Basemap, satellite layer, background

**Label**:
The name of a single named physical feature (a peak, river, lake, range, desert or region) shown on a **Strip Map**.
_Avoid_: Annotation, marker, POI

**Pattern Note**:
A short hand-written description of something visible across an area that has no single name, such as center-pivot irrigation or a forest belt.
_Avoid_: Annotation, label, callout

## In flight

**Position Fix**:
The traveler's current location from the device's GPS, shown on the **Strip Map** without any network connection.
_Avoid_: Location, GPS dot, current position

**Simulated Flight**:
A made-up sequence of **Position Fixes** moving along a **Route**, used to try out the in-flight view without flying.
_Avoid_: Demo mode, fake GPS, playback

**Stale Fix**:
A **Position Fix** too old or too inaccurate to trust, shown faded and not followed by the map.
_Avoid_: Old location, lost signal
