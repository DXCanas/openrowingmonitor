'use strict'
/*
  Open Rowing Monitor, https://github.com/JaapvanEkris/openrowingmonitor

  Tests the split data (0x0037) an app receives from the PM5 rowing service, by replaying a recording through the SessionManager. The recording
  is 195 meters long and ends with the flywheel spinning down, so each replay ends in an unplanned pause.
*/
import { readFileSync } from 'node:fs'
import { mock } from 'node:test'

import { suite } from 'uvu'
import * as assert from 'uvu/assert'

import rowerProfiles from '../../../../../config/rowerProfiles.js'
import { createSessionManager } from '../../../../engine/SessionManager.js'
import { deepMerge } from '../../../../tools/Helper.js'
import { toC2128BitUUID } from '../utils/ORMtoC2Mapper.js'

import { Pm5RowingService } from './Pm5RowingService.js'

const recording = readFileSync('recordings/Oartec_Slider.csv', 'utf8').split(/\s+/).filter((line) => line !== '').map(Number)

const pm5RowingServiceTest = suite('Pm5RowingService')

// The sessionmanager and the rowing service both use the clock, so it has to follow the recording. This also makes a planned rest pass instantly
pm5RowingServiceTest.before.each(() => { mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 }) })
pm5RowingServiceTest.after.each(() => { mock.timers.reset() })

pm5RowingServiceTest('should report a split at its end', () => {
  const { sessionManager, receivedSplits, row } = createConnectedPm5()

  sessionManager.handleCommand('updateIntervalSettings', [distanceInterval(1000, 150)])
  row()

  assert.is(receivedSplits.length, 1)
  assert.is(receivedSplits[0].splitDistance, 150)
  testSplitTimeEqualsElapsedTime(receivedSplits[0])
})

pm5RowingServiceTest('should merge the parts of a split around an unplanned pause', () => {
  const { sessionManager, receivedSplits, row } = createConnectedPm5()

  sessionManager.handleCommand('updateIntervalSettings', [distanceInterval(1000, 300)])
  row()
  assert.is(sessionManager.getMetrics().sessionState, 'Paused')
  assert.is(receivedSplits.length, 0)
  row()

  assert.is(receivedSplits.length, 1)
  assert.is(receivedSplits[0].splitDistance, 300)
  testSplitTimeEqualsElapsedTime(receivedSplits[0])
})

pm5RowingServiceTest('should merge the parts of a split when an unplanned pause is ended by a start command', () => {
  const { sessionManager, receivedSplits, row } = createConnectedPm5()

  sessionManager.handleCommand('updateIntervalSettings', [distanceInterval(300, 300)])
  row()
  assert.is(sessionManager.getMetrics().sessionState, 'Paused')
  sessionManager.handleCommand('start')
  row()

  assert.is(receivedSplits.length, 1)
  assert.is(receivedSplits[0].splitDistance, 300)
  testSplitTimeEqualsElapsedTime(receivedSplits[0])
})

pm5RowingServiceTest('should not include earlier rowing in the first split when a new workout plan is set during an unplanned pause', () => {
  const { sessionManager, receivedSplits, row } = createConnectedPm5()

  sessionManager.handleCommand('updateIntervalSettings', [distanceInterval(2000, 500)])
  row()
  assert.is(sessionManager.getMetrics().sessionState, 'Paused')
  sessionManager.handleCommand('updateIntervalSettings', [distanceInterval(1000, 150)])
  row()

  assert.is(receivedSplits.length, 1)
  assert.is(receivedSplits[0].splitDistance, 150)
  testSplitTimeEqualsElapsedTime(receivedSplits[0])
})

pm5RowingServiceTest('should not include earlier rowing in the first split after a reset during an unplanned pause', () => {
  const { sessionManager, receivedSplits, row } = createConnectedPm5()

  sessionManager.handleCommand('updateIntervalSettings', [distanceInterval(2000, 500)])
  row()
  assert.is(sessionManager.getMetrics().sessionState, 'Paused')
  sessionManager.handleCommand('reset')
  sessionManager.handleCommand('updateIntervalSettings', [distanceInterval(1000, 150)])
  row()

  assert.is(receivedSplits.length, 1)
  assert.is(receivedSplits[0].splitDistance, 150)
  testSplitTimeEqualsElapsedTime(receivedSplits[0])
})

pm5RowingServiceTest('should keep the splits before and after a planned rest separate', () => {
  const { sessionManager, receivedSplits, row } = createConnectedPm5()

  sessionManager.handleCommand('updateIntervalSettings', [distanceInterval(150, 150), { type: 'rest', targetTime: 20 }, distanceInterval(150, 150)])
  row()
  row()

  assert.is(receivedSplits.length, 2)
  assert.is(receivedSplits[0].splitDistance, 150)
  assert.ok(receivedSplits[0].restTime >= 20, `Rest time should be at least 20 seconds, is ${receivedSplits[0].restTime}`)
  assert.is(receivedSplits[1].splitDistance, 150)
  assert.is(receivedSplits[1].restTime, 0)
})

/**
 * Creates a sessionmanager that feeds a PM5 rowing service, with an app subscribed to the split data
 */
function createConnectedPm5 () {
  const config = /** @type {Config} */(/** @type {unknown} */({
    numOfPhasesForAveragingScreenData: 2,
    pm5UpdateInterval: 1000,
    rowerSettings: deepMerge(rowerProfiles.DEFAULT, rowerProfiles.Oartec_Slider),
    userSettings: { sex: 'male' }
  }))
  const sessionManager = createSessionManager(config)
  const rowingService = new Pm5RowingService(config)
  /**
   * @type {Array<{ elapsedTime: number, splitTime: number, splitDistance: number, restTime: number }>}
   */
  const receivedSplits = []

  rowingService.gattService.characteristics.forEach((characteristic) => {
    characteristic.notify = () => true
  })

  const splitData = rowingService.gattService.characteristics.find((characteristic) => characteristic.uuid === toC2128BitUUID('0037'))
  splitData.onSubscriptionChange(/** @type {import('../../ble-host.interface.js').Connection} */({}), true)
  splitData.notify = (_connection, buffer) => {
    if (typeof buffer === 'string') {
      return true
    }

    receivedSplits.push({
      elapsedTime: buffer.readUIntLE(0, 3) / 100,
      splitTime: buffer.readUIntLE(6, 3) / 10,
      splitDistance: buffer.readUIntLE(9, 3),
      restTime: buffer.readUInt16LE(12)
    })

    return true
  }

  sessionManager.on('metricsUpdate', (metrics) => { rowingService.notifyData(metrics) })

  function row () {
    recording.forEach((currentDt) => {
      mock.timers.tick(Math.round(currentDt * 1000))
      sessionManager.handleRotationImpulse(currentDt)
    })
  }

  return { sessionManager, receivedSplits, row }
}

/**
 * @param {number} targetDistance
 * @param {number} splitDistance
 */
function distanceInterval (targetDistance, splitDistance) {
  return { type: 'distance', targetDistance, split: { type: 'distance', targetDistance: splitDistance } }
}

/**
 * The first split of a workout has to last as long as the workout itself (split times are sent in 0.1 seconds, elapsed time in 0.01 seconds)
 *
 * @param {{ elapsedTime: number, splitTime: number }} split
 */
function testSplitTimeEqualsElapsedTime (split) {
  assert.ok(Math.abs(split.splitTime - split.elapsedTime) <= 0.1, `Split time should be ${split.elapsedTime} sec, is ${split.splitTime} sec`)
}

pm5RowingServiceTest.run()
