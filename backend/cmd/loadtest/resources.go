package main

import (
	"context"
	"math"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	resourceSampleInterval = 500 * time.Millisecond
	// procClockTicksPerSec is the Linux USER_HZ value (100 on the Linux
	// systems this harness targets); CPU percentages are approximate if a
	// kernel reports a different clock tick rate.
	procClockTicksPerSec = 100.0
	bytesPerMiB          = 1024 * 1024
)

type ResourceReport struct {
	Samples           int     `json:"samples"`
	SelfCPUAvgPercent float64 `json:"selfCpuAvgPercent"`
	SelfCPUMaxPercent float64 `json:"selfCpuMaxPercent"`
	SelfRSSMaxMiB     float64 `json:"selfRssMaxMiB"`
	TargetCPUAvgPct   float64 `json:"targetCpuAvgPct,omitempty"`
	TargetCPUMaxPct   float64 `json:"targetCpuMaxPct,omitempty"`
	TargetRSSMaxMiB   float64 `json:"targetRssMaxMiB,omitempty"`
	DBSizeMaxMiB      float64 `json:"dbSizeMaxMiB,omitempty"`
	WALSizeMaxMiB     float64 `json:"walSizeMaxMiB,omitempty"`
}

type resourceSampler struct {
	targetPID int
	dbPath    string
}

type resourceAccumulator struct {
	samples        int
	selfSamples    int
	targetSamples  int
	selfCPUTotal   float64
	selfCPUMax     float64
	selfRSSMax     int64
	targetCPUTotal float64
	targetCPUMax   float64
	targetRSSMax   int64
	dbMax          int64
	walMax         int64
}

func (s resourceSampler) start(ctx context.Context) func() *ResourceReport {
	acc := &resourceAccumulator{}
	samplerCtx, cancel := context.WithCancel(ctx)
	var waitGroup sync.WaitGroup
	waitGroup.Go(func() {
		s.sampleLoop(samplerCtx, acc)
	})
	var once sync.Once
	var report *ResourceReport
	return func() *ResourceReport {
		once.Do(func() {
			cancel()
			waitGroup.Wait()
			report = acc.toReport()
		})
		return report
	}
}

// sampleLoop samples process CPU/RSS and database files until ctx is cancelled.
// Cancelling ctx lets waitGroup.Wait return promptly.
func (s resourceSampler) sampleLoop(ctx context.Context, acc *resourceAccumulator) {
	prevWall := time.Now()
	prevSelf, selfOK := readProcStat(os.Getpid())
	prevTarget, targetOK := readProcStat(s.targetPID)
	ticker := time.NewTicker(resourceSampleInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			elapsed := now.Sub(prevWall).Seconds()
			prevWall = now
			self, ok := readProcStat(os.Getpid())
			if ok {
				cpu := 0.0
				if selfOK {
					cpu = cpuPercent(prevSelf, self, elapsed)
				}
				acc.addSelf(cpu, self.rssBytes)
				prevSelf = self
				selfOK = true
			}
			if s.targetPID > 0 {
				target, targetReadOK := readProcStat(s.targetPID)
				if targetReadOK {
					cpu := 0.0
					if targetOK {
						cpu = cpuPercent(prevTarget, target, elapsed)
					}
					acc.addTarget(cpu, target.rssBytes)
					prevTarget = target
					targetOK = true
				}
			}
			if s.dbPath != "" {
				acc.addStorage(fileSize(s.dbPath), fileSize(s.dbPath+"-wal"))
			}
			acc.addSample()
		}
	}
}

func (a *resourceAccumulator) addSelf(cpu float64, rssBytes int64) {
	a.selfSamples++
	a.selfCPUTotal += cpu
	if cpu > a.selfCPUMax {
		a.selfCPUMax = cpu
	}
	if rssBytes > a.selfRSSMax {
		a.selfRSSMax = rssBytes
	}
}

func (a *resourceAccumulator) addStorage(dbSize, walSize int64) {
	a.dbMax = max(a.dbMax, dbSize)
	a.walMax = max(a.walMax, walSize)
}

func (a *resourceAccumulator) addSample() {
	a.samples++
}

func (a *resourceAccumulator) addTarget(cpu float64, rssBytes int64) {
	a.targetSamples++
	a.targetCPUTotal += cpu
	if cpu > a.targetCPUMax {
		a.targetCPUMax = cpu
	}
	if rssBytes > a.targetRSSMax {
		a.targetRSSMax = rssBytes
	}
}

func (a *resourceAccumulator) toReport() *ResourceReport {
	if a.samples == 0 {
		return nil
	}
	report := &ResourceReport{
		Samples:           a.samples,
		SelfCPUMaxPercent: round2(a.selfCPUMax),
		SelfRSSMaxMiB:     round2(float64(a.selfRSSMax) / bytesPerMiB),
		TargetCPUMaxPct:   round2(a.targetCPUMax),
		TargetRSSMaxMiB:   round2(float64(a.targetRSSMax) / bytesPerMiB),
		DBSizeMaxMiB:      round2(float64(a.dbMax) / bytesPerMiB),
		WALSizeMaxMiB:     round2(float64(a.walMax) / bytesPerMiB),
	}
	if a.selfSamples > 0 {
		report.SelfCPUAvgPercent = round2(a.selfCPUTotal / float64(a.selfSamples))
	}
	if a.targetSamples > 0 {
		report.TargetCPUAvgPct = round2(a.targetCPUTotal / float64(a.targetSamples))
	}
	return report
}

func round2(value float64) float64 {
	return math.Round(value*100) / 100
}

type procStat struct {
	cpuTicks uint64
	rssBytes int64
}

// readProcStat parses /proc/<pid>/stat on Linux. The comm field may contain
// spaces and parentheses, so parsing starts after the last ')'.
func readProcStat(pid int) (procStat, bool) {
	if pid <= 0 {
		return procStat{}, false
	}
	data, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return procStat{}, false
	}
	return parseProcStat(string(data))
}

func parseProcStat(line string) (procStat, bool) {
	closeParen := strings.LastIndexByte(line, ')')
	if closeParen < 0 || closeParen+2 >= len(line) {
		return procStat{}, false
	}
	fields := strings.Fields(line[closeParen+2:])
	// Fields after comm start at field 3 (state). utime is field 14 (index 11)
	// and stime is field 15 (index 12); rss is field 24 (index 21).
	if len(fields) < 22 {
		return procStat{}, false
	}
	userTicks, errUser := strconv.ParseUint(fields[11], 10, 64)
	sysTicks, errSys := strconv.ParseUint(fields[12], 10, 64)
	rssPages, errRSS := strconv.ParseInt(fields[21], 10, 64)
	if errUser != nil || errSys != nil || errRSS != nil || rssPages < 0 {
		return procStat{}, false
	}
	return procStat{
		cpuTicks: userTicks + sysTicks,
		rssBytes: rssPages * int64(os.Getpagesize()),
	}, true
}

func cpuPercent(previous, current procStat, elapsedSeconds float64) float64 {
	if elapsedSeconds <= 0 || current.cpuTicks < previous.cpuTicks {
		return 0
	}
	delta := float64(current.cpuTicks-previous.cpuTicks) / procClockTicksPerSec
	return round2(delta / elapsedSeconds * 100)
}

func fileSize(path string) int64 {
	info, err := os.Stat(path)
	if err != nil {
		return 0
	}
	return info.Size()
}
