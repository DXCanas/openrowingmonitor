'use strict'
/**
 * @copyright {@link https://github.com/JaapvanEkris/openrowingmonitor|OpenRowingMonitor}
 *
 * @file This test checks that the SessionManager stamps strokes with the time at which they were rowed, for the routes that lead to a (new) session.
 * The impulses are fed at the pace of a mocked clock, so the timestamp of each stroke can be compared with the clock.
 *
 * The tests, in order of appearance:
 * - FirstSession_01 and _02: The first session, without a workout plan and with a workout plan received before rowing
 * - NewSession_01 to _06: A new session after earlier rowing, by pause and reset, pause and a new workout plan, the same twice, stop and a new workout
 *   plan, pause and only a start, and stop and only a start with splits
 */
// @vitest-environment node
import { test, assert, describe, vi, beforeEach, afterEach } from 'vitest'
import rowerProfiles from '../../config/rowerProfiles.js'
import { deepMerge } from '../tools/Helper.js'
import { cleanSimulatorDrive, createImpulseStream, createStrokeChain, fuzzing } from './utils/BasicCurves.ts'

import { createSessionManager, type CommandName } from './SessionManager.ts'

const theoreticalConfig = {
  loglevel: {
    default: 'silent',
    RowingEngine: 'silent'
  },
  numOfPhasesForAveragingScreenData: 2,
  userSettings: {
    sex: 'male'
  },
  rowerSettings: deepMerge(rowerProfiles.DEFAULT, rowerProfiles.Theoretical_Model)
}

const workoutPlan = [{ type: 'distance', targetDistance: 2000, split: { type: 'distance', targetDistance: 500 } }]
const workoutPlanWithShortSplits = [{ type: 'distance', targetDistance: 2000, split: { type: 'distance', targetDistance: 20 } }]

const strokesPerBlock = 4
const restDuration = 60 // Seconds, well above maximumStrokeTimeBeforePause
const maximumDeviation = 0.1 // Seconds

const impulses = createImpulseStream(createStrokeChain(cleanSimulatorDrive, strokesPerBlock), 6, fuzzing.noNoise).currentDt

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Date.UTC(2026, 0, 1, 12, 0, 0) })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Timestamps of the first session', () => {
  /**
   * @description Test the timestamps when rowing starts without a workout plan
   */
  test('FirstSession_01: Rowing without a workout plan', () => {
    const rower = createSimulatedRower()
    rower.row()
    testTimestamps(rower, 1, 1)
  })

  /**
   * @description Test the timestamps when a workout plan is received before the first stroke
   */
  test('FirstSession_02: Workout plan and start before rowing', () => {
    const rower = createSimulatedRower()
    rower.command('updateIntervalSettings', workoutPlan)
    rower.command('start')
    rower.rest()
    rower.row()
    testTimestamps(rower, 1, 1)
  })
})

describe('Timestamps of a new session after earlier rowing', () => {
  /**
   * @description Test the timestamps after a reset, which also resets the moving time
   */
  test('NewSession_01: Pause, then reset', () => {
    const rower = createSimulatedRower()
    rower.row()
    rower.rest()
    rower.command('reset')
    rower.row()
    testTimestamps(rower, 2, 2)
  })

  /**
   * @description Test the timestamps when the moving time continues from a warm-up
   */
  test('NewSession_02: Pause, then a new workout plan and start', () => {
    const rower = createSimulatedRower()
    rower.row()
    rower.rest()
    rower.command('updateIntervalSettings', workoutPlan)
    rower.command('start')
    rower.row()
    testTimestamps(rower, 2, 2)
  })

  /**
   * @description Test that the deviation doesn't grow with each new session
   */
  test('NewSession_03: Pause, then a new workout plan and start, twice', () => {
    const rower = createSimulatedRower()
    rower.row()
    rower.rest()
    rower.command('updateIntervalSettings', workoutPlan)
    rower.command('start')
    rower.row()
    rower.rest()
    rower.command('updateIntervalSettings', workoutPlan)
    rower.command('start')
    rower.row()
    testTimestamps(rower, 3, 3)
  })

  /**
   * @description Test the timestamps when the earlier session was stopped instead of paused
   */
  test('NewSession_04: Stop, then a new workout plan and start', () => {
    const rower = createSimulatedRower()
    rower.row()
    rower.command('stop')
    rower.rest()
    rower.command('updateIntervalSettings', workoutPlan)
    rower.command('start')
    rower.row()
    testTimestamps(rower, 2, 2)
  })

  /**
   * @description Test the timestamps when the session keeps its start, but the split was started by the pause
   */
  test('NewSession_05: Pause, then start without a new workout plan', () => {
    const rower = createSimulatedRower()
    rower.row()
    rower.rest()
    rower.command('start')
    rower.row()
    testTimestamps(rower, 2, 2)
  })

  /**
   * @description Test the timestamps when the session keeps its start, but the split was started while rowing
   */
  test('NewSession_06: Stop, then start without a new workout plan, with splits', () => {
    const rower = createSimulatedRower()
    rower.command('updateIntervalSettings', workoutPlanWithShortSplits)
    rower.row()
    rower.command('stop')
    rower.rest()
    rower.command('start')
    rower.row()
    testTimestamps(rower, 2, 2)
  })
})

/**
 * @description Feeds a SessionManager at the pace of the mocked clock, and records the timestamp of each datapoint sent while rowing. The deviation
 * of the start of each drive is taken from the clock at the moment it is sent
 */
function createSimulatedRower () {
  const sessionManager = createSessionManager(theoreticalConfig)
  const clockAtStart = Date.now()
  const timestamps: number[] = []
  const deviations: number[] = []
  let time = 0
  let timeSinceLastImpulse = 0
  let numberOfSessionStarts = 0

  sessionManager.on('metricsUpdate', (metrics) => {
    if (metrics.metricsContext.isSessionStart) { numberOfSessionStarts++ }
    if (metrics.sessionState === 'Rowing') {
      timestamps.push(metrics.timestamp.getTime())
      if (metrics.metricsContext.isDriveStart) { deviations.push((metrics.timestamp.getTime() - Date.now()) / 1000) }
    }
  })

  // The mocked clock only holds whole milliseconds, so it follows the exact time to prevent rounding errors from adding up
  function advanceClock (duration: number) {
    time += duration
    vi.advanceTimersByTime(clockAtStart + Math.round(time * 1000) - Date.now())
  }

  function row () {
    impulses.forEach((currentDt) => {
      advanceClock(currentDt)
      sessionManager.handleRotationImpulse(timeSinceLastImpulse + currentDt)
      timeSinceLastImpulse = 0
    })
  }

  // The sensor is silent during the rest, so the first impulse after it spans the entire rest
  function rest () {
    advanceClock(restDuration)
    timeSinceLastImpulse += restDuration
  }

  function command (commandName: CommandName, data?: unknown) {
    sessionManager.handleCommand(commandName, data)
  }

  return {
    row,
    rest,
    command,
    timestamps,
    deviations,
    getNumberOfSessionStarts: () => numberOfSessionStarts
  }
}

function testTimestamps (rower: ReturnType<typeof createSimulatedRower>, expectedNumberOfBlocks: number, expectedNumberOfSessionStarts: number) {
  const largestDeviation = Math.max(...rower.deviations.map((deviation) => Math.abs(deviation)))
  const largestStepBack = Math.max(...rower.timestamps.slice(1).map((timestamp, i) => (rower.timestamps[i] - timestamp) / 1000))
  assert.strictEqual(rower.getNumberOfSessionStarts(), expectedNumberOfSessionStarts, `Expected ${expectedNumberOfSessionStarts} session starts, encountered ${rower.getNumberOfSessionStarts()}`)
  assert.strictEqual(rower.deviations.length, expectedNumberOfBlocks * strokesPerBlock, `Expected ${expectedNumberOfBlocks * strokesPerBlock} drives, encountered ${rower.deviations.length}`)
  assert.isAtMost(largestDeviation, maximumDeviation, `The timestamp of a drive should be within ${maximumDeviation} sec of the clock, encountered ${largestDeviation} sec`)
  assert.isAtMost(largestStepBack, 0, `Timestamps should never run backwards, encountered a step of ${largestStepBack} sec`)
}
